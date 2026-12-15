// ═══════════════════════════════════════════════════════════════
// 👥 ELOS EMPLOYEES MANAGEMENT SYSTEM v2.1
// نظام شامل لإدارة الموظفين والرواتب والسلف والإجازات
// ═══════════════════════════════════════════════════════════════

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const fmt = window.fmt;
const escapeHtml = window.escapeHtml;

let employees = [];
let salaries = [];
let advances = [];
let deductions = [];            // خصومات معلّقة
let _pendingDeductionIds = [];  // خصومات هتتخصم من الراتب الجاري صرفه
let _pendingBonusIds = [];      // 🎁 مكافآت معلّقة هتتضاف للراتب الجاري حسابه
let vacations = [];
let attendance = [];
let currentTab = 'employees';

const employeePaging = {
  salaries: { page: 1, pageSize: 50, total: 0 },
  advances: { page: 1, pageSize: 50, total: 0 },
  attendance: { page: 1, pageSize: 50, total: 0 }
};

function updateEmployeesPager(kind, rowCount) {
  const state = employeePaging[kind];
  const cap = document.getElementById(`${kind}Cap`);
  if (cap) cap.textContent = `معروض ${rowCount} من إجمالي ${state.total}`;
  const prev = document.getElementById(`${kind}Prev`);
  const next = document.getElementById(`${kind}Next`);
  if (prev) prev.disabled = state.page <= 1;
  if (next) next.disabled = state.page * state.pageSize >= state.total;
}

function changeEmployeesPage(kind, delta) {
  const state = employeePaging[kind];
  if (!state) return;
  const nextPage = state.page + delta;
  const lastPage = Math.max(1, Math.ceil(state.total / state.pageSize));
  if (nextPage < 1 || nextPage > lastPage) return;
  state.page = nextPage;
  if (kind === 'salaries') loadSalaries();
  if (kind === 'advances') loadAdvances();
  if (kind === 'attendance') loadAttendance();
}

function applyEmployeesPage(kind, payload) {
  const state = employeePaging[kind];
  const rows = Array.isArray(payload) ? payload : (payload.rows || []);
  state.total = Array.isArray(payload) ? rows.length : Number(payload.total || 0);
  state.page = Array.isArray(payload) ? 1 : Number(payload.page || state.page);
  state.pageSize = Array.isArray(payload) ? Math.max(rows.length, 1) : Number(payload.pageSize || state.pageSize);
  updateEmployeesPager(kind, rows.length);
  return rows;
}

// ═══════════════════════════════════════════════════════════════

function refreshEmployeeIcons(container) {
  if (window.LucideInit) window.LucideInit.autoReplaceEmojis(container);
}
// 📊 LOAD DATA
// ═══════════════════════════════════════════════════════════════
// ⏰ حضور النهارده — خريطة employee_id → صف الحضور (لأزرار حضور/انصراف)
let attendanceToday = {};

async function loadAttendanceToday() {
  try {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const res = await fetch(`elos-db://employee-attendance?date=${today}`);
    const rows = res.ok ? await res.json() : [];
    attendanceToday = {};
    (Array.isArray(rows) ? rows : []).forEach(r => { attendanceToday[r.employee_id] = r; });
  } catch (e) { attendanceToday = {}; }
}

// زرار حضور/انصراف — التوقيت من السيرفر (جهاز المحل) مش من جهاز الكاشير
// ⏰ نص التأخير «س ساعة ود دقيقة»
function latenessText(min) {
  const m = Math.max(0, Number(min) || 0); const h = Math.floor(m / 60), r = m % 60;
  if (h && r) return `${h} ساعة و${r} دقيقة`;
  if (h) return `${h} ساعة`;
  return `${r} دقيقة`;
}
window.toggleLateValue = function () {
  const mode = document.getElementById('employeeLateMode')?.value || 'none';
  const g = document.getElementById('employeeLateValueGroup');
  const l = document.getElementById('employeeLateValueLabel');
  if (g) g.style.display = mode === 'none' ? 'none' : '';
  if (l) l.textContent = mode === 'per_minute' ? 'قيمة الخصم لكل دقيقة (ج.م)' : mode === 'per_hour' ? 'قيمة الخصم لكل ساعة (ج.م)' : 'قيمة الخصم عن اليوم (ج.م)';
};

window.clockEmployee = async function (employeeId, action) {
  try {
    const res = await fetch('elos-db://employee-clock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id: employeeId, action })
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || 'فشل التسجيل');
    if (action === 'in') {
      // ⏰ جاي في ميعاده ولا متأخر؟
      if (out.is_late) {
        const ded = Number(out.deduction) > 0 ? ` — خصم ${fmt(out.deduction)} ج.م اتسجّل تلقائيًا` : ' — بدون خصم';
        showToast(`🟠 ${out.employee_name} متأخر ${latenessText(out.late_minutes)} (ميعاده ${out.shift_start}، حضر ${out.time})${ded}`, 'warning', 7000);
      } else if (out.shift_start && out.late_minutes > 0) {
        showToast(`🟢 اتسجل حضور ${out.employee_name} الساعة ${out.time} — جوّه فترة السماح (${latenessText(out.late_minutes)})`, 'success', 5000);
      } else if (out.shift_start) {
        showToast(`🟢 ${out.employee_name} جاي في ميعاده — حضور ${out.time}`, 'success');
      } else {
        showToast(`🟢 اتسجل حضور ${out.employee_name} الساعة ${out.time}`, 'success');
      }
    } else {
      showToast(`🔴 اتسجل انصراف ${out.employee_name} الساعة ${out.time} (حضر ${out.check_in})`, 'success');
    }
    await loadAttendanceToday();
    renderEmployees();
    loadStats();
  } catch (e) {
    showToast(e.message, 'error');
  }
};

// خلية حضور/انصراف حسب حالة الموظف النهارده
function clockButtonsHtml(e) {
  const att = attendanceToday[e.id];
  if (e.status && e.status !== 'active') return '';
  if (!att || !att.check_in) {
    return `<button class="wh-row-btn" style="color:var(--success)" onclick="clockEmployee(${e.id}, 'in')" title="تسجيل حضور دلوقتي (بساعة الجهاز)" aria-label="تسجيل حضور"><i data-lucide="alarm-clock-check"></i></button>`;
  }
  if (!att.check_out) {
    return `<button class="wh-row-btn" style="color:var(--warning)" onclick="clockEmployee(${e.id}, 'out')" title="حاضر من ${att.check_in} — تسجيل انصراف دلوقتي" aria-label="تسجيل انصراف"><i data-lucide="alarm-clock-minus"></i></button>`;
  }
  return `<span class="wh-row-btn" style="color:var(--success);opacity:0.6;cursor:default" title="اليوم اكتمل: حضور ${att.check_in} — انصراف ${att.check_out}"><i data-lucide="check-check"></i></span>`;
}

async function loadEmployees() {
  try {
    const res = await fetch('elos-db://employees');
    if (!res.ok) throw new Error(await res.text());
    employees = await res.json();
    await loadAttendanceToday();
    renderEmployees();
    populateEmployeeSelects();
    updateDepartmentsList();
  } catch (error) {
    Logger.error('Error loading employees:', error);
    // ما نسيبش الجدول على «جاري التحميل...» — نعرض سبب الفشل (غالباً 403 صلاحيات)
    const tbody = document.getElementById('employeesBody');
    if (tbody) {
      let msg = 'تعذر تحميل الموظفين';
      try {
        const parsed = JSON.parse(error.message);
        if (parsed && parsed.error) msg = parsed.error;
      } catch (_) {}
      tbody.innerHTML = `
        <tr>
          <td colspan="10" class="empty-state">
            <div class="empty-state-icon">🚫</div>
            <div>${escapeHtml(msg)}</div>
          </td>
        </tr>`;
    }
  }
}

async function loadSalaries() {
  try {
    const params = new URLSearchParams({ page: employeePaging.salaries.page, pageSize: employeePaging.salaries.pageSize });
    const employeeId = document.getElementById('filterSalaryEmployee')?.value || '';
    const month = document.getElementById('filterSalaryMonth')?.value || '';
    const year = document.getElementById('filterSalaryYear')?.value || '';
    const search = document.getElementById('searchSalaryEmployee')?.value?.trim() || '';
    if (employeeId) params.set('employee_id', employeeId);
    if (month) params.set('month', month);
    if (year) params.set('year', year);
    if (search) params.set('search', search);
    const res = await fetch(`elos-db://employee-salaries?${params}`);
    if (!res.ok) throw new Error(await res.text());
    salaries = applyEmployeesPage('salaries', await res.json());
    renderSalaries();
  } catch (error) {
    Logger.error('Error loading salaries:', error);
  }
}

async function loadAdvances() {
  try {
    const params = new URLSearchParams({ page: employeePaging.advances.page, pageSize: employeePaging.advances.pageSize });
    const employeeId = document.getElementById('filterAdvanceEmployee')?.value || '';
    const status = document.getElementById('filterAdvanceStatus')?.value || '';
    const search = document.getElementById('searchAdvanceEmployee')?.value?.trim() || '';
    if (employeeId) params.set('employee_id', employeeId);
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    const res = await fetch(`elos-db://employee-advances?${params}`);
    if (!res.ok) throw new Error(await res.text());
    advances = applyEmployeesPage('advances', await res.json());
    renderAdvances();
    updateAdvancesSummary();
  } catch (error) {
    Logger.error('Error loading advances:', error);
  }
}

// ═══════════════════════════════════════════════════════════════
// ➖ الخصومات المعلّقة
// ═══════════════════════════════════════════════════════════════
async function loadDeductions() {
  try {
    const res = await fetch('elos-db://employee-deductions');
    if (!res.ok) throw new Error(await res.text());
    deductions = await res.json();
    renderDeductions();
  } catch (error) {
    Logger.error('Error loading deductions:', error);
  }
}

function renderDeductions() {
  const tbody = document.getElementById('deductionsBody');
  if (!tbody) return;
  if (!deductions.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state"><div class="empty-state-icon">➖</div><div>لا توجد خصومات</div></td></tr>`;
    return;
  }
  tbody.innerHTML = deductions.map((d, idx) => {
    const applied = d.status === 'applied';
    const reserved = !applied && d.applied_salary_id;
    const label = applied ? '✅ اتخصم' : (reserved ? '🔒 محجوز لراتب' : '⏳ متاح');
    const badge = applied ? 'approved' : (reserved ? 'active' : 'pending');
    return `
    <tr>
      <td>${idx + 1}</td>
      <td><strong>${d.employee_name || 'غير معروف'}</strong></td>
      <td style="color:var(--danger);font-weight:700">${money(d.amount || 0)}</td>
      <td>${d.reason || '—'}</td>
      <td><span class="badge badge-${badge}">${label}</span></td>
      <td>${formatDate(d.created_at)}</td>
      <td class="actions-cell" onclick="event.stopPropagation()">${(!applied && !reserved) ? `
        <div class="wh-row-actions"><div class="wh-menu">
          <button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
          <div class="wh-menu-list"><button class="wh-menu-item wh-menu-item--danger" onclick="closeWhRowMenus(); deleteDeduction(${d.id})"><i data-lucide="trash-2"></i><span>حذف الخصم</span></button></div>
        </div></div>` : ''}</td>
    </tr>`;
  }).join('');

  refreshEmployeeIcons(tbody);
}

function openDeductionModal() {
  document.getElementById('deductionForm').reset();
  document.getElementById('deductionModal').classList.add('active');
}
function closeDeductionModal() {
  document.getElementById('deductionModal').classList.remove('active');
}

async function handleDeductionSubmit(e) {
  e.preventDefault();
  const empId = parseInt(document.getElementById('deductionEmployeeId').value);
  const amount = parseFloat(document.getElementById('deductionAmount').value) || 0;
  const reason = document.getElementById('deductionReason').value;
  if (!empId) return showToast('اختر الموظف', 'error');
  if (amount <= 0) return showToast('أدخل مبلغ الخصم', 'error');
  try {
    const res = await fetch('elos-db://employee-deduction-add', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id: empId, amount, reason })
    });
    if (!res.ok) throw new Error(await res.text());
    showToast('➖ تم تسجيل الخصم — هيتخصم من أول راتب', 'success');
    closeDeductionModal();
    await loadDeductions();
  } catch (error) {
    Logger.error('Error adding deduction:', error);
    showToast('حدث خطأ أثناء تسجيل الخصم', 'error');
  }
}

async function deleteDeduction(id) {
  const confirmed = await showConfirm('حذف الخصم المعلّق؟', 'حذف', 'إلغاء', 'danger');
  if (!confirmed) return;
  try {
    const res = await fetch(`elos-db://employee-deduction-delete/${id}`, { method: 'POST' });
    const t = await res.text(); let d; try { d = JSON.parse(t); } catch { d = { error: t }; }
    if (!res.ok) throw new Error(d.error || 'فشل الحذف');
    showToast('تم حذف الخصم', 'success');
    await loadDeductions();
  } catch (error) {
    Logger.error('Error deleting deduction:', error);
    showToast(error.message || 'حدث خطأ', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🎁 المكافآت المعلّقة (مرآة الخصومات — تُضاف لأول راتب)
// ═══════════════════════════════════════════════════════════════
let bonuses = [];

async function loadBonuses() {
  try {
    const res = await fetch('elos-db://employee-bonuses');
    if (!res.ok) throw new Error(await res.text());
    bonuses = await res.json();
    renderBonuses();
  } catch (error) {
    Logger.error('Error loading bonuses:', error);
  }
}

function renderBonuses() {
  const tbody = document.getElementById('bonusesBody');
  if (!tbody) return;
  if (!bonuses.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state"><div class="empty-state-icon">🎁</div><div>لا توجد مكافآت</div></td></tr>`;
    return;
  }
  tbody.innerHTML = bonuses.map((b, idx) => {
    const applied = b.status === 'applied';
    const reserved = !applied && b.applied_salary_id;
    const label = applied ? '✅ اتصرفت' : (reserved ? '🔒 محجوزة لراتب' : '⏳ متاحة');
    const badge = applied ? 'approved' : (reserved ? 'active' : 'pending');
    return `
    <tr>
      <td>${idx + 1}</td>
      <td><strong>${b.employee_name || 'غير معروف'}</strong></td>
      <td style="color:var(--success);font-weight:700">${money(b.amount || 0)}</td>
      <td>${b.reason || '—'}</td>
      <td><span class="badge badge-${badge}">${label}</span></td>
      <td>${formatDate(b.created_at)}</td>
      <td class="actions-cell" onclick="event.stopPropagation()">${(!applied && !reserved) ? `
        <div class="wh-row-actions"><div class="wh-menu">
          <button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
          <div class="wh-menu-list"><button class="wh-menu-item wh-menu-item--danger" onclick="closeWhRowMenus(); deleteBonus(${b.id})"><i data-lucide="trash-2"></i><span>حذف المكافأة</span></button></div>
        </div></div>` : ''}</td>
    </tr>`;
  }).join('');

  refreshEmployeeIcons(tbody);
}

function openBonusModal() {
  document.getElementById('bonusForm').reset();
  document.getElementById('bonusModal').classList.add('active');
}
function closeBonusModal() {
  document.getElementById('bonusModal').classList.remove('active');
}

async function handleBonusSubmit(e) {
  e.preventDefault();
  const empId = parseInt(document.getElementById('bonusEmployeeId').value);
  const amount = parseFloat(document.getElementById('bonusAmount').value) || 0;
  const reason = document.getElementById('bonusReason').value;
  if (!empId) return showToast('اختر الموظف', 'error');
  if (amount <= 0) return showToast('أدخل مبلغ المكافأة', 'error');
  try {
    const res = await fetch('elos-db://employee-bonus-add', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id: empId, amount, reason })
    });
    if (!res.ok) throw new Error(await res.text());
    showToast('🎁 تم تسجيل المكافأة — هتتضاف لأول راتب', 'success');
    closeBonusModal();
    await loadBonuses();
  } catch (error) {
    Logger.error('Error adding bonus:', error);
    showToast('حدث خطأ أثناء تسجيل المكافأة', 'error');
  }
}

async function deleteBonus(id) {
  const confirmed = await showConfirm('حذف المكافأة المعلّقة؟', 'حذف', 'إلغاء', 'danger');
  if (!confirmed) return;
  try {
    const res = await fetch(`elos-db://employee-bonus-delete/${id}`, { method: 'POST' });
    const t = await res.text(); let d; try { d = JSON.parse(t); } catch { d = { error: t }; }
    if (!res.ok) throw new Error(d.error || 'فشل الحذف');
    showToast('تم حذف المكافأة', 'success');
    await loadBonuses();
  } catch (error) {
    Logger.error('Error deleting bonus:', error);
    showToast(error.message || 'حدث خطأ', 'error');
  }
}

async function loadVacations() {
  try {
    const res = await fetch('elos-db://employee-vacations');
    if (!res.ok) throw new Error(await res.text());
    vacations = await res.json();
    renderVacations();
  } catch (error) {
    Logger.error('Error loading vacations:', error);
  }
}

async function loadAttendance() {
  try {
    const params = new URLSearchParams({
      page: employeePaging.attendance.page,
      pageSize: employeePaging.attendance.pageSize,
      include_sessions: 'true'
    });
    const employeeId = document.getElementById('filterAttendanceEmployee')?.value || '';
    const fromDate = document.getElementById('filterAttendanceFrom')?.value || '';
    const toDate = document.getElementById('filterAttendanceTo')?.value || '';
    const status = document.getElementById('filterAttendanceStatus')?.value || '';
    const search = document.getElementById('searchAttendanceEmployee')?.value?.trim() || '';
    if (employeeId) params.set('employee_id', employeeId);
    if (fromDate) params.set('from_date', fromDate);
    if (toDate) params.set('to_date', toDate);
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    const res = await fetch(`elos-db://employee-attendance?${params}`);
    if (!res.ok) throw new Error(await res.text());
    attendance = applyEmployeesPage('attendance', await res.json());
    renderAttendance();
  } catch (error) {
    Logger.error('Error loading attendance:', error);
  }
}

async function loadStats() {
  try {
    const res = await fetch('elos-db://employees-stats');
    if (!res.ok) throw new Error(await res.text());
    const stats = await res.json();

    document.getElementById('statEmployees').textContent = stats.totalEmployees || 0;
    // الكارت = التزام العقد الشهري (اللابل بيقول كده صراحة دلوقتي)، والمدفوع
    // فعلاً في الشهر سطر تحته — الرقمين مختلفين والفرق مهم.
    document.getElementById('statSalaries').textContent = money(stats.monthlyPayroll ?? stats.totalSalaries ?? 0);
    const paidEl = document.getElementById('statSalariesPaid');
    if (paidEl) paidEl.textContent = `مدفوع الشهر: ${money(stats.paidThisMonth || 0)}`;

    // ⚠️ انجراف: راتب متعلَّم «مدفوع» ومالوش قيد خزينة — كاش خرج والخزنة
    //    ماتعرفش. بيتقال بدل ما يتبلع.
    const drift = stats.salariesNotInSafe;
    const driftEl = document.getElementById('salaryDriftAlert');
    if (driftEl) {
      if (drift && drift.count > 0) {
        driftEl.style.display = '';
        driftEl.textContent = `⚠️ ${drift.count} راتب متعلَّم «مدفوع» ومالوش قيد في الخزينة (${money(drift.amount)}) — الخزنة مش شايفة الصرف ده.`;
      } else {
        driftEl.style.display = 'none';
      }
    }
    document.getElementById('statAdvances').textContent = stats.activeAdvances || 0;
    document.getElementById('statVacations').textContent = stats.pendingVacations || 0;
    document.getElementById('statAttendance').textContent = stats.todayAttendance || 0;
  } catch (error) {
    Logger.error('Error loading stats:', error);
  }
}

// ═══════════════════════════════════════════════════════════════
// 🎯 TAB SWITCHING
// ═══════════════════════════════════════════════════════════════
function switchTab(tabName) {
  currentTab = tabName;

  document.querySelectorAll('.tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.tab === tabName);
  });

  document.querySelectorAll('.panel').forEach(panel => {
    panel.classList.remove('active');
  });

  const panelMap = {
    'employees': 'employeesPanel',
    'salaries': 'salariesPanel',
    'advances': 'advancesPanel',
    'vacations': 'vacationsPanel',
    'attendance': 'attendancePanel',
    'reports': 'reportsPanel'
  };

  document.getElementById(panelMap[tabName])?.classList.add('active');

  // Load data for tab
  switch(tabName) {
    case 'employees': loadEmployees(); break;
    case 'salaries': loadSalaries(); break;
    case 'advances': loadAdvances(); loadDeductions(); loadBonuses(); break;
    case 'vacations': loadVacations(); break;
    case 'attendance': loadAttendance(); break;
  }
}

// ═══════════════════════════════════════════════════════════════
// ⚙️ الوضع المبسّط — إخفاء تبويبات الحضور والإجازات (افتراضي: مبسّط)
// ═══════════════════════════════════════════════════════════════
function getEmployeesSimpleMode() {
  try {
    const s = JSON.parse(localStorage.getItem('appSettings') || '{}');
    // الافتراضي مبسّط (مخفي) لو الإعداد مش متسجّل
    return s.employees_simple_mode !== false;
  } catch (e) { return true; }
}

function applyEmployeesSimpleMode() {
  const simple = getEmployeesSimpleMode();
  document.querySelectorAll('.tab-advanced').forEach(t => { t.style.display = simple ? 'none' : ''; });
  const label = document.getElementById('employeesModeLabel');
  if (label) label.textContent = simple ? 'المزيد' : 'إخفاء المتقدّم';
  // لو المستخدم كان واقف على تبويب اتخفى، رجّعه للموظفين
  if (simple && (currentTab === 'vacations' || currentTab === 'attendance')) switchTab('employees');
}

function toggleEmployeesSimpleMode() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem('appSettings') || '{}'); } catch (e) {}
  s.employees_simple_mode = !getEmployeesSimpleMode();
  try { localStorage.setItem('appSettings', JSON.stringify(s)); } catch (e) {}
  applyEmployeesSimpleMode();
  showToast(s.employees_simple_mode ? 'تم إخفاء الحضور والإجازات (وضع مبسّط)' : 'تم إظهار الحضور والإجازات', 'info');
}

// ═══════════════════════════════════════════════════════════════
// 🎨 RENDER EMPLOYEES
// ═══════════════════════════════════════════════════════════════
function renderEmployees() {
  const tbody = document.getElementById('employeesBody');
  let filtered = [...employees];

  // Apply filters
  const search = document.getElementById('searchEmployee')?.value?.toLowerCase() || '';
  const dept = document.getElementById('filterDepartment')?.value || '';
  const status = document.getElementById('filterStatus')?.value || '';

  if (search) filtered = filtered.filter(e => e.name?.toLowerCase().includes(search));
  if (dept) filtered = filtered.filter(e => e.department === dept);
  if (status) filtered = filtered.filter(e => e.status === status);

  if (!filtered.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" class="empty-state">
          <div class="empty-state-icon">👥</div>
          <div>لا يوجد موظفين</div>
        </td>
      </tr>
    `;
    return;
  }

  const _empIsAdmin = isEmployeesAdmin();
  tbody.innerHTML = filtered.map((e, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td>
        <strong style="cursor:pointer;color:var(--accent)" onclick="viewEmployeeProfile(${e.id})">${e.name}</strong>
      </td>
      <td>${e.job_title || '-'}</td>
      <td>${e.department || '-'}</td>
      <td>${e.phone || '-'}</td>
      <td>${formatDate(e.hire_date)}</td>
      <td>
        <strong>${money(e.salary || 0)}</strong>
        ${e.salary_type === 'hourly' ? `/ساعة (${money(e.hourly_rate || 0)} ج.م)${isWeeklyEmp(e) ? ' · أسبوعي' : ''}` : (isWeeklyEmp(e) ? 'ج.م/أسبوع' : 'ج.م/شهر')}
      </td>
      <td>${e.vacation_balance || 0} يوم</td>
      <td><span class="badge badge-${e.status || 'active'}">${getStatusLabel(e.status)}</span></td>
      <td class="actions-cell" onclick="event.stopPropagation()">
        <div class="wh-row-actions">
          ${clockButtonsHtml(e)}
          <button class="wh-row-btn" onclick="openEmpStatement(${e.id})" title="كشف الحساب" aria-label="كشف الحساب"><i data-lucide="scroll-text"></i></button>
          <button class="wh-row-btn" onclick="viewEmployeeProfile(${e.id})" title="عرض الملف" aria-label="عرض الملف"><i data-lucide="user-round-search"></i></button>
          <div class="wh-menu">
            <button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
            <div class="wh-menu-list">
              <button class="wh-menu-item" onclick="closeWhRowMenus(); editEmployee(${e.id})"><i data-lucide="pencil"></i><span>تعديل الموظف</span></button>
              ${_empIsAdmin ? `<button class="wh-menu-item" onclick="closeWhRowMenus(); openMobileInviteModal(${e.id})"><i data-lucide="smartphone"></i><span>تفعيل موبايل للموظف</span></button>` : ''}
              <button class="wh-menu-item wh-menu-item--danger" onclick="closeWhRowMenus(); deleteEmployee(${e.id})"><i data-lucide="trash-2"></i><span>حذف الموظف</span></button>
            </div>
          </div>
        </div>
      </td>
    </tr>
  `).join('');

  refreshEmployeeIcons(tbody);
}

function filterEmployees() { renderEmployees(); }

// ═══════════════════════════════════════════════════════════════
// 🎨 RENDER SALARIES
// ═══════════════════════════════════════════════════════════════
function renderSalaries() {
  const tbody = document.getElementById('salariesBody');
  const filtered = salaries;
  const rowOffset = (employeePaging.salaries.page - 1) * employeePaging.salaries.pageSize;

  if (!filtered.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="12" class="empty-state">
          <div class="empty-state-icon">💰</div>
          <div>لا توجد رواتب</div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered.map((s, idx) => {
    const emp = employees.find(e => e.id === s.employee_id);
    const isHourly = emp?.salary_type === 'hourly';
    const hoursInfo = s.total_hours ? `<br><small style="color:var(--text-secondary);font-size:10px">(${s.total_hours} ساعة)</small>` : '';
    const salaryTypeBadge = (isHourly ? '<span class="badge badge-approved" style="font-size:9px;margin-right:4px">بالساعة</span>' : '')
      + (isWeekSalaryRow(s) ? '<span class="badge badge-pending" style="font-size:9px;margin-right:4px">أسبوعي</span>' : '');

    return `
      <tr>
        <td>${rowOffset + idx + 1}</td>
        <td>
          <strong>${emp?.name || 'غير معروف'}</strong>
          ${salaryTypeBadge}
        </td>
        <td>${salaryPeriodText(s)}</td>
        <td>
          ${money(s.base_salary || 0)}
          ${hoursInfo}
        </td>
        <td style="color:var(--success)">${money(s.allowances || 0)}</td>
        <td style="color:var(--success)">${money(s.bonus || 0)}</td>
        <td style="color:var(--success);font-weight:${((s.repair_commission || 0) + (s.sales_commission || 0) + (s.target_bonus || 0)) > 0 ? '700' : '400'}"
            title="صيانة: ${money(s.repair_commission || 0)} | مبيعات: ${money(s.sales_commission || 0)} | تارجت: ${money(s.target_bonus || 0)}">
          ${money((s.repair_commission || 0) + (s.sales_commission || 0) + (s.target_bonus || 0))}
          ${(s.target_bonus || 0) > 0 ? '<span title="شامل مكافأة التارجت">🎯</span>' : ''}
        </td>
        <td>${(s.deductions || 0) > 0 ? `<span style="background:rgba(239,68,68,0.12);color:var(--danger);font-weight:700;padding:2px 8px;border-radius:6px">${money(s.deductions)}</span>` : '<span style="color:var(--text-secondary)">0</span>'}</td>
        <td>${(s.advance_deduction || 0) > 0 ? `<span style="background:rgba(239,68,68,0.12);color:var(--danger);font-weight:700;padding:2px 8px;border-radius:6px" title="قسط سلفة">🤝 ${money(s.advance_deduction)}</span>` : '<span style="color:var(--text-secondary)">0</span>'}</td>
        <td><strong style="color:var(--accent)">${money(s.net_salary || 0)}</strong></td>
        <td><span class="badge badge-${s.status || 'pending'}">${getSalaryStatus(s.status)}</span></td>
        <td class="actions-cell" onclick="event.stopPropagation()">
          <div class="wh-row-actions">
            ${s.status === 'pending' ? `<button class="wh-row-btn" onclick="paySalary(${s.id})" title="صرف الراتب" aria-label="صرف الراتب"><i data-lucide="banknote"></i></button>` : ''}
            <div class="wh-menu">
              <button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
              <div class="wh-menu-list">
                ${s.status === 'pending' ? `<button class="wh-menu-item" onclick="closeWhRowMenus(); openDeductionsModal(${s.id})"><i data-lucide="badge-minus"></i><span>إضافة خصم</span></button>` : ''}
                <button class="wh-menu-item wh-menu-item--danger" onclick="closeWhRowMenus(); deleteSalary(${s.id})"><i data-lucide="trash-2"></i><span>حذف الراتب</span></button>
              </div>
            </div>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  refreshEmployeeIcons(tbody);
}

function filterSalaries() {
  employeePaging.salaries.page = 1;
  loadSalaries();
}

// ═══════════════════════════════════════════════════════════════
// 🎨 RENDER ADVANCES
// ═══════════════════════════════════════════════════════════════
function renderAdvances() {
  const tbody = document.getElementById('advancesBody');
  const filtered = advances;
  const rowOffset = (employeePaging.advances.page - 1) * employeePaging.advances.pageSize;

  if (!filtered.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" class="empty-state">
          <div class="empty-state-icon">💳</div>
          <div>لا توجد سلف</div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered.map((a, idx) => {
    const emp = employees.find(e => e.id === a.employee_id);
    const paid = a.paid_amount || 0;
    const remaining = a.amount - paid;

    return `
      <tr>
        <td>${rowOffset + idx + 1}</td>
        <td><strong>${emp?.name || 'غير معروف'}</strong></td>
        <td>${money(a.amount)}</td>
        <td>${a.installments_count || 1}</td>
        <td>${money(a.installment_amount || a.amount)}</td>
        <td style="color:var(--success)">${money(paid)}</td>
        <td style="color:var(--danger)">${money(remaining)}</td>
        <td>${formatDate(a.created_at)}</td>
        <td><span class="badge badge-${a.status}">${getAdvanceStatus(a.status)}</span></td>
        <td class="actions-cell" onclick="event.stopPropagation()">
          <div class="wh-row-actions"><div class="wh-menu">
            <button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
            <div class="wh-menu-list">
              ${a.status === 'pending' ? `<button class="wh-menu-item" onclick="closeWhRowMenus(); approveAdvance(${a.id})"><i data-lucide="check"></i><span>موافقة على السلفة</span></button><button class="wh-menu-item" onclick="closeWhRowMenus(); rejectAdvance(${a.id})"><i data-lucide="x"></i><span>رفض السلفة</span></button>` : ''}
              <button class="wh-menu-item wh-menu-item--danger" onclick="closeWhRowMenus(); deleteAdvance(${a.id})"><i data-lucide="trash-2"></i><span>حذف السلفة</span></button>
            </div>
          </div></div>
        </td>
      </tr>
    `;
  }).join('');

  refreshEmployeeIcons(tbody);
}

function filterAdvances() {
  employeePaging.advances.page = 1;
  loadAdvances();
}

function updateAdvancesSummary() {
  const active = advances.filter(a => a.status === 'active' || a.status === 'approved');
  const totalAmount = active.reduce((sum, a) => sum + (a.amount || 0), 0);
  const totalPaid = active.reduce((sum, a) => sum + (a.paid_amount || 0), 0);
  const totalRemaining = totalAmount - totalPaid;

  document.getElementById('totalActiveAdvances').textContent = active.length;
  document.getElementById('totalAdvancesAmount').textContent = money(totalAmount);
  document.getElementById('totalPaidAdvances').textContent = money(totalPaid);
  document.getElementById('totalRemainingAdvances').textContent = money(totalRemaining);
}

// ═══════════════════════════════════════════════════════════════
// 🎨 RENDER VACATIONS
// ═══════════════════════════════════════════════════════════════
function renderVacations() {
  const tbody = document.getElementById('vacationsBody');
  let filtered = [...vacations];

  const empId = document.getElementById('filterVacationEmployee')?.value || '';
  const type = document.getElementById('filterVacationType')?.value || '';
  const status = document.getElementById('filterVacationStatus')?.value || '';

  if (empId) filtered = filtered.filter(v => v.employee_id == empId);
  if (type) filtered = filtered.filter(v => v.vacation_type === type);
  if (status) filtered = filtered.filter(v => v.status === status);

  if (!filtered.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="empty-state">
          <div class="empty-state-icon">🏖️</div>
          <div>لا توجد طلبات إجازة</div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered.map((v, idx) => {
    const emp = employees.find(e => e.id === v.employee_id);
    return `
      <tr>
        <td>${idx + 1}</td>
        <td><strong>${emp?.name || 'غير معروف'}</strong></td>
        <td><span class="badge badge-${v.vacation_type === 'annual' ? 'approved' : v.vacation_type === 'sick' ? 'sick' : 'pending'}">${getVacationType(v.vacation_type)}</span></td>
        <td>${formatDate(v.from_date)}</td>
        <td>${formatDate(v.to_date)}</td>
        <td>${v.days_count || 0} يوم</td>
        <td>${v.reason || '-'}</td>
        <td><span class="badge badge-${v.status}">${getVacationStatus(v.status)}</span></td>
        <td class="actions-cell" onclick="event.stopPropagation()">
          <div class="wh-row-actions">
            ${v.status === 'pending' ? `<button class="wh-row-btn" onclick="approveVacation(${v.id})" title="موافقة" aria-label="موافقة"><i data-lucide="check"></i></button>` : ''}
            <div class="wh-menu"><button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
              <div class="wh-menu-list">${v.status === 'pending' ? `<button class="wh-menu-item" onclick="closeWhRowMenus(); rejectVacation(${v.id})"><i data-lucide="x"></i><span>رفض الطلب</span></button>` : ''}<button class="wh-menu-item wh-menu-item--danger" onclick="closeWhRowMenus(); deleteVacation(${v.id})"><i data-lucide="trash-2"></i><span>حذف الطلب</span></button></div>
            </div>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  refreshEmployeeIcons(tbody);
}

function filterVacations() { renderVacations(); }

// ═══════════════════════════════════════════════════════════════
// 🎨 RENDER ATTENDANCE
// ═══════════════════════════════════════════════════════════════
function renderAttendance() {
  const tbody = document.getElementById('attendanceBody');
  const filtered = attendance;
  const rowOffset = (employeePaging.attendance.page - 1) * employeePaging.attendance.pageSize;

  if (!filtered.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="empty-state">
          <div class="empty-state-icon">📋</div>
          <div>لا توجد سجلات</div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered.map((a, idx) => {
    const emp = employees.find(e => e.id === a.employee_id);

    // حساب الساعات بناءً على الفترات المتعددة إذا كانت موجودة
    let hours = '-';
    let timeDisplay = `${a.check_in || '-'} - ${a.check_out || '-'}`;

    if (a.sessions && Array.isArray(a.sessions) && a.sessions.length > 0) {
      // استخدام الفترات المتعددة
      hours = calculateTotalWorkHours(a.sessions);
      const sessionsList = a.sessions.map(s => {
        if (s.check_in && s.check_out) {
          return `${s.check_in} - ${s.check_out}`;
        } else if (s.check_in) {
          return `${s.check_in} - ...`;
        }
        return '';
      }).filter(Boolean).join('<br>');
      timeDisplay = sessionsList || timeDisplay;
    } else {
      // استخدام الطريقة القديمة
      hours = calculateWorkHours(a.check_in, a.check_out);
    }

    const hasMultipleSessions = a.sessions && a.sessions.length > 1;

    return `
      <tr>
        <td>${rowOffset + idx + 1}</td>
        <td><strong>${emp?.name || 'غير معروف'}</strong></td>
        <td>${formatDate(a.attendance_date || a.date)}</td>
        <td style="font-size:11px;line-height:1.4">${timeDisplay}${hasMultipleSessions ? '<br><small style="color:var(--accent)">(' + a.sessions.length + ' فترة)</small>' : ''}</td>
        <td><strong style="color:var(--accent)">${hours}</strong></td>
        <td><span class="badge badge-${a.status}">${getAttendanceStatus(a.status)}</span></td>
        <td>${Number(a.late_minutes) > 0 ? `<span style="color:${a.status === 'late' ? 'var(--danger)' : 'var(--text-secondary)'};font-weight:700">${latenessText(a.late_minutes)}</span>${a.late_deduction_id ? ' <small title="اتسجّل خصم تأخير تلقائي">💸</small>' : ''}` : '-'}</td>
        <td>${a.notes || '-'}</td>
        <td class="actions-cell" onclick="event.stopPropagation()">
          <div class="wh-row-actions">
            <button class="wh-row-btn" onclick="editAttendance(${a.id})" title="تعديل الحضور" aria-label="تعديل الحضور"><i data-lucide="pencil"></i></button>
            <div class="wh-menu"><button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
              <div class="wh-menu-list"><button class="wh-menu-item wh-menu-item--danger" onclick="closeWhRowMenus(); deleteAttendance(${a.id})"><i data-lucide="trash-2"></i><span>حذف السجل</span></button></div>
            </div>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  refreshEmployeeIcons(tbody);
}

function filterAttendance() {
  employeePaging.attendance.page = 1;
  loadAttendance();
}

// ═══════════════════════════════════════════════════════════════
// 👤 EMPLOYEE MODAL
// ═══════════════════════════════════════════════════════════════

// 🔗 تحميل قائمة المستخدمين لربط حساب الدخول بالموظف (أساس عمولة البائع)
// currentEmpId: عشان نعلّم الحساب المرتبط حالياً ونستثني المرتبطين بموظفين تانيين
let _usersCache = null;
async function populateLinkedUserSelect(currentEmpId) {
  const select = document.getElementById('employeeLinkedUser');
  if (!select) return;
  try {
    if (!_usersCache) {
      const res = await fetch('elos-db://users');
      if (!res.ok) throw new Error(await res.text());
      _usersCache = await res.json();
    }
    const options = ['<option value="">— غير مرتبط —</option>'];
    let selectedId = '';
    let linkedCount = 0;
    for (const u of _usersCache) {
      if (u.is_active === 0) continue;
      const linkedToThis = currentEmpId && u.employee_id === currentEmpId;
      const linkedToOther = u.employee_id && !linkedToThis;
      if (linkedToThis) {
        linkedCount++;
        if (!selectedId) selectedId = String(u.id);
      }
      const label = `${u.display_name || u.username} (${u.username})${linkedToOther ? ' — مرتبط بموظف آخر' : ''}`;
      options.push(`<option value="${u.id}" ${linkedToOther ? 'disabled' : ''}>${label}</option>`);
    }
    select.innerHTML = options.join('');
    select.value = selectedId;
    // نحفظ القيمة الأصلية — الحفظ بيبعت linked_user_id بس لو اتغيرت فعلاً،
    // عشان الحفظ العادي ميفكش ربط حسابات إضافية متربطة من صفحة المستخدمين
    select.dataset.initial = selectedId;
    const hint = document.getElementById('employeeLinkedUserHint');
    if (hint) {
      if (linkedCount > 1) {
        hint.textContent = `ℹ️ الموظف مرتبط بـ ${linkedCount} حسابات — كلها بتتحسب له (الإدارة الكاملة من صفحة المستخدمين)`;
        hint.style.display = 'block';
      } else {
        hint.style.display = 'none';
      }
    }
  } catch (e) {
    // مش أدمن أو فشل التحميل — نسيب القائمة بخيار "غير مرتبط" بس
    Logger.warn('Could not load users for linking:', e);
    select.innerHTML = '<option value="">— تعذّر تحميل المستخدمين —</option>';
  }
}

// 🎯 وصف نطاق تارجت المبيعات للعرض (فراغ لو "الكل" — نفس الشكل القديم)
function scopeLabel(scope) {
  const labels = { device: ' (الأجهزة فقط)', accessory: ' (الإكسسوارات فقط)', repair_part: ' (قطع الغيار فقط)' };
  return labels[scope] || '';
}

// 🔧 إظهار حقول تارجت الفني بس لما النظام المختار = target
function toggleRepairTargetFields() {
  const mode = document.getElementById('employeeRepairIncentiveMode')?.value;
  const fields = document.getElementById('repairTargetFields');
  if (fields) fields.style.display = mode === 'target' ? 'block' : 'none';
}

// ⏱️ وقت احتساب حافز الفني إعداد عام لكل الفنيين (الإعدادات > الصيانة).
//    بنعرضه هنا عشان اللي بيظبط الموظف يعرف الحافز بيتسجل إمتى.
function renderRepairCommissionTimingHint() {
  const el = document.getElementById('repairCommissionTimingHint');
  if (!el) return;
  let timing = 'delivered';
  try { timing = JSON.parse(localStorage.getItem('appSettings') || '{}').repairCommissionTiming || 'delivered'; } catch (e) {}
  const isReady = timing === 'ready';
  el.innerHTML = '⏱️ الحافز بيتسجل حالياً: <b>'
    + (isReady ? 'أول ما الجهاز يبقى «جاهز للتسليم»' : 'عند تسليم الجهاز للعميل')
    + '</b> — إعداد عام لكل الفنيين، بيتغيّر من <b>الإعدادات ← الصيانة</b>.';
}

function openEmployeeModal() {
  setTimeout(() => { try { toggleLateValue(); } catch (e) {} }, 0);
  document.getElementById('employeeModalTitle').textContent = 'إضافة موظف جديد';
  document.getElementById('employeeForm').reset();
  document.getElementById('employeeId').value = '';
  document.getElementById('employeeHireDate').value = new Date().toISOString().split('T')[0];
  document.getElementById('employeeSalaryType').value = 'monthly';
  const pcNew = document.getElementById('employeePayCycle');
  if (pcNew) { pcNew.value = 'monthly'; pcNew.dataset.initial = 'monthly'; }
  toggleSalaryFields(); // تحديث عرض الحقول
  toggleRepairTargetFields();
  renderRepairCommissionTimingHint();
  _usersCache = null; // تحديث حالة الربط من السيرفر
  populateLinkedUserSelect(null);
  document.getElementById('employeeModal').classList.add('active');
}

function closeEmployeeModal() {
  document.getElementById('employeeModal').classList.remove('active');
}

function editEmployee(id) {
  const emp = employees.find(e => e.id === id);
  if (!emp) return;

  document.getElementById('employeeModalTitle').textContent = 'تعديل بيانات الموظف';
  document.getElementById('employeeId').value = emp.id;
  document.getElementById('employeeName').value = emp.name || '';
  document.getElementById('employeeNationalId').value = emp.national_id || '';
  document.getElementById('employeePhone').value = emp.phone || '';
  document.getElementById('employeeEmail').value = emp.email || '';
  document.getElementById('employeeJobTitle').value = emp.job_title || '';
  document.getElementById('employeeDepartment').value = emp.department || '';
  document.getElementById('employeeSalaryType').value = emp.salary_type || 'monthly';
  const pcEdit = document.getElementById('employeePayCycle');
  if (pcEdit) { pcEdit.value = isWeeklyEmp(emp) ? 'weekly' : 'monthly'; pcEdit.dataset.initial = pcEdit.value; }
  document.getElementById('employeeSalary').value = emp.salary || 0;
  document.getElementById('employeeHourlyRate').value = emp.hourly_rate || 0;
  document.getElementById('employeeAllowances').value = emp.allowances || 0;
  document.getElementById('employeeCommissionPct').value = emp.repair_commission_pct || 0;
  // 🔧 نظام حافز الفني (نسبة دائمة / تارجت بالعدد)
  document.getElementById('employeeRepairIncentiveMode').value = emp.repair_incentive_mode || 'commission';
  document.getElementById('employeeRepairTargetCount').value = emp.repair_target_count || 0;
  document.getElementById('employeeRepairTargetReward').value = emp.repair_target_reward || 0;
  document.getElementById('employeeRepairOverType').value = emp.repair_over_incentive_type || 'amount';
  document.getElementById('employeeRepairOverValue').value = emp.repair_over_incentive_value || 0;
  toggleRepairTargetFields();
  renderRepairCommissionTimingHint();
  // 💰 حوافز البائع
  document.getElementById('employeeSalesPct').value = emp.sales_commission_pct || 0;
  document.getElementById('employeeMonthlyTarget').value = emp.monthly_target || 0;
  document.getElementById('employeeTargetScope').value = emp.target_scope || 'all';
  document.getElementById('employeeTargetReward').value = emp.target_reward || 0;
  document.getElementById('employeeOverTargetPct').value = emp.over_target_pct || 0;
  document.getElementById('employeeShiftStart').value = emp.shift_start || '';
  document.getElementById('employeeShiftEnd').value = emp.shift_end || '';
  document.getElementById('employeeLateGrace').value = emp.late_grace_minutes || 0;
  document.getElementById('employeeLateMode').value = emp.late_deduct_mode || 'none';
  document.getElementById('employeeLateValue').value = emp.late_deduct_value || 0;
  toggleLateValue();
  _usersCache = null;
  populateLinkedUserSelect(emp.id);
  document.getElementById('employeeVacationBalance').value = emp.vacation_balance || 21;
  document.getElementById('employeeHireDate').value = emp.hire_date || '';
  document.getElementById('employeeStatus').value = emp.status || 'active';

  toggleSalaryFields(); // تحديث عرض الحقول
  document.getElementById('employeeAddress').value = emp.address || '';
  document.getElementById('employeeNotes').value = emp.notes || '';

  document.getElementById('employeeModal').classList.add('active');
}

async function handleEmployeeSubmit(e) {
  e.preventDefault();

  const id = document.getElementById('employeeId').value;
  const salaryType = document.getElementById('employeeSalaryType').value;

  const data = {
    name: document.getElementById('employeeName').value,
    national_id: document.getElementById('employeeNationalId').value,
    phone: document.getElementById('employeePhone').value,
    email: document.getElementById('employeeEmail').value,
    job_title: document.getElementById('employeeJobTitle').value,
    department: document.getElementById('employeeDepartment').value,
    salary_type: salaryType,
    // 📅 دورة الراتب — الراتب والبدل «لكل دورة»
    pay_cycle: document.getElementById('employeePayCycle')?.value === 'weekly' ? 'weekly' : 'monthly',
    salary: parseFloat(document.getElementById('employeeSalary').value) || 0,
    hourly_rate: parseFloat(document.getElementById('employeeHourlyRate').value) || 0,
    allowances: parseFloat(document.getElementById('employeeAllowances').value) || 0,
    repair_commission_pct: parseFloat(document.getElementById('employeeCommissionPct').value) || 0,
    // 🔧 نظام حافز الفني
    repair_incentive_mode: document.getElementById('employeeRepairIncentiveMode').value || 'commission',
    repair_target_count: parseInt(document.getElementById('employeeRepairTargetCount').value) || 0,
    repair_target_reward: parseFloat(document.getElementById('employeeRepairTargetReward').value) || 0,
    repair_over_incentive_type: document.getElementById('employeeRepairOverType').value || 'amount',
    repair_over_incentive_value: parseFloat(document.getElementById('employeeRepairOverValue').value) || 0,
    // 💰 حوافز البائع
    sales_commission_pct: parseFloat(document.getElementById('employeeSalesPct').value) || 0,
    monthly_target: parseFloat(document.getElementById('employeeMonthlyTarget').value) || 0,
    target_scope: document.getElementById('employeeTargetScope').value || 'all',
    target_reward: parseFloat(document.getElementById('employeeTargetReward').value) || 0,
    over_target_pct: parseFloat(document.getElementById('employeeOverTargetPct').value) || 0,
    // ⏰ مواعيد الحضور وخصم التأخير
    shift_start: document.getElementById('employeeShiftStart')?.value || '',
    shift_end: document.getElementById('employeeShiftEnd')?.value || '',
    late_grace_minutes: parseInt(document.getElementById('employeeLateGrace')?.value, 10) || 0,
    late_deduct_mode: document.getElementById('employeeLateMode')?.value || 'none',
    late_deduct_value: parseFloat(document.getElementById('employeeLateValue')?.value) || 0,
    vacation_balance: parseInt(document.getElementById('employeeVacationBalance').value) || 21,
    hire_date: document.getElementById('employeeHireDate').value,
    status: document.getElementById('employeeStatus').value,
    address: document.getElementById('employeeAddress').value,
    notes: document.getElementById('employeeNotes').value
  };

  // 🔗 نبعت linked_user_id بس لو المستخدم غيّر الاختيار فعلاً — السيرفر بيفك ربط
  // كل الحسابات التانية لما يستقبله، فالإرسال الدائم كان بيفك ربط الحسابات الإضافية
  const luSelect = document.getElementById('employeeLinkedUser');
  if (luSelect && luSelect.value !== (luSelect.dataset.initial || '')) {
    data.linked_user_id = luSelect.value || null;
  }

  try {
    const endpoint = id ? `elos-db://employee-update/${id}` : 'elos-db://employee-add';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });

    if (!res.ok) throw new Error(await res.text());

    showToast(id ? 'تم تحديث بيانات الموظف' : 'تم إضافة الموظف بنجاح', 'success');
    closeEmployeeModal();
    await loadEmployees();
    await loadStats();
  } catch (error) {
    Logger.error('Error saving employee:', error);
    showToast('حدث خطأ أثناء الحفظ', 'error');
  }
}

async function deleteEmployee(id) {
  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm('هل أنت متأكد من حذف هذا الموظف؟', 'حذف', 'إلغاء', 'danger');
  if (!confirmed) return;

  try {
    const res = await fetch(`elos-db://employee-delete/${id}`, { method: 'POST' });
    if (!res.ok) {
      const t = await res.text();
      let msg; try { msg = JSON.parse(t).error; } catch { msg = t; }
      // ✅ موظف عنده تاريخ (رواتب/سلف/عمولات...) — نعرض بديل الإيقاف بدل الحذف
      if (res.status === 400 && msg && msg.includes('تاريخ مسجل')) {
        const deactivate = await showConfirm(`${msg}\n\nتحب نحوّله "غير نشط" دلوقتي؟`, 'تحويل لغير نشط', 'إلغاء', 'warning');
        if (deactivate) {
          const upRes = await fetch(`elos-db://employee-update/${id}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'inactive' })
          });
          if (!upRes.ok) throw new Error('فشل تحويل الموظف لغير نشط');
          showToast('تم تحويل الموظف إلى "غير نشط" — تاريخه محفوظ', 'success');
          await loadEmployees();
          await loadStats();
        }
        return;
      }
      throw new Error(msg || 'فشل الحذف');
    }

    showToast('تم حذف الموظف', 'success');
    await loadEmployees();
    await loadStats();
  } catch (error) {
    Logger.error('Error deleting employee:', error);
    showToast(error.message || 'حدث خطأ أثناء الحذف', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 👤 EMPLOYEE PROFILE — بطاقة الموظف بمنتقي شهر + KPIs شهرية
// ═══════════════════════════════════════════════════════════════
let _profileEmpId = null;

function onProfileMonthChange() {
  const ym = document.getElementById('profileMonth')?.value;
  if (_profileEmpId && ym) viewEmployeeProfile(_profileEmpId, ym);
}

// ═══════════════════════════════════════════════════════════════
// 📅 ملخص اليوم — تذاكر الفني في يوم محدد بحالتها + عمولة كل تذكرة
// ═══════════════════════════════════════════════════════════════
const DAY_TICKET_STATUS = {
  'received': { label: 'مستلم', color: '#f59e0b' },
  'diagnosing': { label: 'قيد الفحص', color: '#3b82f6' },
  'waiting_approval': { label: 'انتظار الموافقة', color: '#f59e0b' },
  'in_repair': { label: 'تحت الصيانة', color: '#3b82f6' },
  'ready': { label: 'جاهز للتسليم', color: '#8b5cf6' },
  'delivered': { label: 'تم التسليم', color: '#10b981' },
  'cancelled': { label: 'ملغي', color: '#ef4444' },
  'refunded': { label: 'مرتجع', color: '#ef4444' }
};

function openEmployeeDaySummary(dateStr) {
  if (!_profileEmpId) return;
  const day = dateStr || new Date().toISOString().slice(0, 10);

  let modal = document.getElementById('daySummaryModal');
  if (modal) modal.remove();
  modal = document.createElement('div');
  modal.id = 'daySummaryModal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10050;display:flex;align-items:center;justify-content:center;padding:20px;';
  modal.innerHTML = `
    <div style="background:var(--bg-secondary,#fff);color:var(--text-primary,#111);border:1px solid var(--border,#e5e7eb);border-radius:14px;max-width:760px;width:100%;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 10px 40px rgba(0,0,0,0.3);" dir="rtl">
      <div style="display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid var(--border,#e5e7eb);">
        <h3 style="margin:0;font-size:16px;">📅 ملخص اليوم</h3>
        <input type="date" id="daySummaryDate" class="form-input" value="${day}"
          style="width:auto;padding:6px 10px;font-size:13px;"
          onchange="openEmployeeDaySummary(this.value)">
        <button onclick="document.getElementById('daySummaryModal').remove()"
          style="margin-inline-start:auto;background:none;border:none;font-size:22px;cursor:pointer;color:var(--text-secondary,#666);">&times;</button>
      </div>
      <div id="daySummaryBody" style="padding:16px 18px;overflow-y:auto;">
        <div style="text-align:center;padding:30px;color:var(--text-secondary,#666);">⏳ جاري التحميل...</div>
      </div>
    </div>`;
  // إغلاق بالضغط على الخلفية
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
  document.body.appendChild(modal);

  loadEmployeeDaySummary(_profileEmpId, day);
}
window.openEmployeeDaySummary = openEmployeeDaySummary;

async function loadEmployeeDaySummary(empId, day) {
  const bodyEl = document.getElementById('daySummaryBody');
  if (!bodyEl) return;
  try {
    const res = await fetch(`elos-db://employee-day-summary?employee_id=${empId}&date=${day}`);
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();

    const dayLabel = new Date(day + 'T00:00:00').toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    const activityLabel = { received: '📥 استلمها اليوم', ready: '✅ جهّزها اليوم', delivered: '📦 سلّمها اليوم', updated: '🔧 اشتغل عليها' };

    if (!data.tickets.length) {
      bodyEl.innerHTML = `
        <div style="text-align:center;margin-bottom:10px;font-weight:700;">${escapeHtml(data.employee.name)} — ${dayLabel}</div>
        <div style="text-align:center;padding:36px;color:var(--text-secondary,#666);">
          <div style="font-size:34px;margin-bottom:8px;">🗓️</div>
          لا توجد تذاكر لهذا الفني في اليوم ده
          ${data.total_commission ? `<div style="margin-top:10px;color:var(--success,#10b981);font-weight:700;">لكن فيه عمولة مسجلة: ${fmt(data.total_commission)} ج.م</div>` : ''}
        </div>`;
      return;
    }

    const rows = data.tickets.map((t, i) => {
      const st = DAY_TICKET_STATUS[t.status] || { label: t.status, color: '#666' };
      const device = [t.device_brand, t.device_model].filter(Boolean).join(' ') || '-';
      const cancelBadge = t.cancel_pending ? ' <span style="color:#ef4444;font-size:10px;font-weight:700;">(🚫 ملغي — بانتظار التسليم)</span>' : '';
      return `
        <tr>
          <td>${i + 1}</td>
          <td><strong>${escapeHtml(t.ticket_no || t.id)}</strong></td>
          <td>${escapeHtml(device)}</td>
          <td>${escapeHtml(t.customer_name || '-')}</td>
          <td><span style="color:${st.color};font-weight:700;">${st.label}</span>${cancelBadge}
            <div style="font-size:10px;color:var(--text-secondary,#888);">${activityLabel[t.day_activity] || ''}</div>
          </td>
          <td>${fmt(t.total_cost || 0)}</td>
          <td style="font-weight:700;color:${t.day_commission > 0 ? 'var(--success,#10b981)' : 'var(--text-secondary,#888)'};">
            ${t.day_commission ? fmt(t.day_commission) : '—'}
          </td>
        </tr>`;
    }).join('');

    bodyEl.innerHTML = `
      <div style="text-align:center;margin-bottom:12px;font-weight:700;">${escapeHtml(data.employee.name)} — ${dayLabel}</div>

      <div style="display:flex;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
        <div style="flex:1;min-width:120px;background:var(--bg-tertiary,#f3f4f6);border-radius:10px;padding:10px;text-align:center;">
          <div style="font-size:20px;font-weight:800;">${data.total_tickets}</div>
          <div style="font-size:11px;color:var(--text-secondary,#666);">تذاكر اليوم</div>
        </div>
        <div style="flex:1;min-width:120px;background:var(--bg-tertiary,#f3f4f6);border-radius:10px;padding:10px;text-align:center;">
          <div style="font-size:20px;font-weight:800;color:#10b981;">${data.delivered_count}</div>
          <div style="font-size:11px;color:var(--text-secondary,#666);">تم تسليمها</div>
        </div>
        <div style="flex:1;min-width:120px;background:var(--bg-tertiary,#f3f4f6);border-radius:10px;padding:10px;text-align:center;">
          <div style="font-size:20px;font-weight:800;color:var(--success,#10b981);">${fmt(data.total_commission)}</div>
          <div style="font-size:11px;color:var(--text-secondary,#666);">عمولة اليوم (ج.م)</div>
        </div>
      </div>

      <div class="table-wrapper">
        <table style="width:100%;">
          <thead>
            <tr>
              <th>#</th>
              <th>التذكرة</th>
              <th>الجهاز</th>
              <th>العميل</th>
              <th>الحالة</th>
              <th>التكلفة</th>
              <th>العمولة</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
          <tfoot>
            <tr style="font-weight:800;background:var(--bg-tertiary,#f3f4f6);">
              <td colspan="5">الإجمالي (${data.total_tickets} تذكرة)</td>
              <td></td>
              <td style="color:var(--success,#10b981);">${fmt(data.total_commission)}</td>
            </tr>
          </tfoot>
        </table>
      </div>`;
  } catch (e) {
    Logger.error('Day summary error:', e);
    let msg = 'فشل تحميل ملخص اليوم';
    try { const p = JSON.parse(e.message); if (p.error) msg = p.error; } catch (_) {}
    bodyEl.innerHTML = `<div style="text-align:center;padding:30px;color:var(--danger,#ef4444);">🚫 ${escapeHtml(msg)}</div>`;
  }
}

async function viewEmployeeProfile(id, ym) {
  const emp = employees.find(e => e.id === id);
  if (!emp) return;
  _profileEmpId = id;

  // شهر العرض (YYYY-MM) — الافتراضي الشهر الحالي
  const now = new Date();
  if (!ym) ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const [ymYear, ymMonth] = ym.split('-').map(Number);
  const monthPicker = document.getElementById('profileMonth');
  if (monthPicker) monthPicker.value = ym;

  // Get employee's data
  const empSalaries = salaries.filter(s => s.employee_id === id);
  const empAdvances = advances.filter(a => a.employee_id === id);
  const empVacations = vacations.filter(v => v.employee_id === id);

  const totalSalaries = empSalaries.reduce((sum, s) => sum + (s.net_salary || 0), 0);
  const activeAdvances = empAdvances.filter(a => a.status === 'active' || a.status === 'approved');
  const totalAdvances = activeAdvances.reduce((sum, a) => sum + (a.amount - (a.paid_amount || 0)), 0);

  // ✅ بيانات الشهر المختار: عمولات صيانة + مبيعات + حضور + متاح الراتب + تارجت
  let empCommissions = [];
  let totalCommission = 0;
  let totalCommissionTickets = 0;
  let overdueCommission = 0;
  let salesCommTotal = 0;
  let availability = null;
  let attendanceCounts = { present: 0, absent: 0, late: 0 };
  let salesSummary = null;
  let pendingDeductionsTotal = 0;
  try {
    const [commRes, overdueRes, salesCommRes, availRes, attRes, sumRes, dedRes] = await Promise.all([
      fetch(`elos-db://technician-commissions?employee_id=${id}&month=${ym}`),
      (() => {
        const prev = new Date(ymYear, ymMonth - 2, 1);
        const prevMonth = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
        return fetch(`elos-db://technician-commissions?employee_id=${id}&month_to=${prevMonth}&status=pending&available=1`);
      })(),
      fetch(`elos-db://sales-commissions?employee_id=${id}&month=${ym}`),
      fetch(`elos-db://employee-availability?employee_id=${id}&year=${ymYear}&month=${ymMonth}`),
      fetch(`elos-db://employee-attendance?employee_id=${id}&month=${ym}`),
      fetch(`elos-db://employee-sales-summary?employee_id=${id}&year=${ymYear}&month=${ymMonth}`),
      fetch(`elos-db://employee-deductions?employee_id=${id}&status=pending&available=1`)
    ]);
    if (commRes.ok) {
      const commData = await commRes.json();
      empCommissions = commData.commissions || [];
      totalCommission = commData.totalAmount || 0;
      totalCommissionTickets = commData.totalTickets || 0;
    }
    // ✅ متأخرات عمولة من شهور سابقة (مستحقة وغير محجوزة لأي راتب) — كانت مخفية تماماً
    if (overdueRes.ok) {
      overdueCommission = (await overdueRes.json()).totalAmount || 0;
    }
    if (salesCommRes.ok) {
      salesCommTotal = (await salesCommRes.json()).totalAmount || 0;
    }
    if (availRes.ok) availability = await availRes.json();
    if (attRes.ok) {
      const attRows = await attRes.json();
      for (const a of (Array.isArray(attRows) ? attRows : (attRows.attendance || []))) {
        if (a.status === 'present' || a.status === 'half_day') attendanceCounts.present++;
        else if (a.status === 'absent') attendanceCounts.absent++;
        else if (a.status === 'late') { attendanceCounts.present++; attendanceCounts.late++; }
      }
    }
    if (sumRes.ok) salesSummary = await sumRes.json();
    if (dedRes.ok) {
      const dedRows = await dedRes.json();
      pendingDeductionsTotal = (Array.isArray(dedRows) ? dedRows : []).reduce((s, d) => s + (Number(d.amount) || 0), 0);
    }
  } catch (e) { console.error('Failed to load profile month data:', e); }

  // إجمالي حوافز الشهر = عمولات صيانة + عمولات مبيعات + مكافأة تارجت متوقعة
  const projectedTargetBonus = salesSummary?.target?.projected_bonus || 0;
  const totalIncentives = elosRound((totalCommission + salesCommTotal + projectedTargetBonus));

  const content = `
    <div class="employee-profile">
      <div class="profile-sidebar">
        <div class="profile-avatar">${emp.name?.charAt(0) || '👤'}</div>
        <div class="profile-name">${emp.name}</div>
        <div class="profile-job">${emp.job_title || '-'} • ${emp.department || '-'}</div>
        <span class="badge badge-${emp.status}">${getStatusLabel(emp.status)}</span>

        <div class="profile-stats">
          <div class="profile-stat">
            <div class="profile-stat-value">${money(emp.salary || 0)}</div>
            <div class="profile-stat-label">الراتب (${payCycleLabel(emp)})</div>
          </div>
          <div class="profile-stat">
            <div class="profile-stat-value">${emp.vacation_balance || 0}</div>
            <div class="profile-stat-label">رصيد الإجازات</div>
          </div>
          <div class="profile-stat">
            <div class="profile-stat-value">${money(totalAdvances)}</div>
            <div class="profile-stat-label">سلف متبقية</div>
          </div>
          <div class="profile-stat">
            <div class="profile-stat-value">${empSalaries.length}</div>
            <div class="profile-stat-label">رواتب مصروفة</div>
          </div>

          <!-- 📅 KPIs شهر العرض -->
          <div class="profile-stat" style="border-top:1px solid var(--border);padding-top:12px;margin-top:8px">
            <div class="profile-stat-value">${attendanceCounts.present} / ${attendanceCounts.absent}${attendanceCounts.late ? ` / ${attendanceCounts.late}` : ''}</div>
            <div class="profile-stat-label">حضور / غياب${attendanceCounts.late ? ' / تأخير' : ''} (${ym})</div>
          </div>
          <div class="profile-stat">
            <div class="profile-stat-value" style="color:var(--success)">${money(totalIncentives)}</div>
            <div class="profile-stat-label">إجمالي حوافز الشهر (صيانة + مبيعات${projectedTargetBonus > 0 ? ' + تارجت' : ''})</div>
          </div>
          ${pendingDeductionsTotal > 0 ? `
          <div class="profile-stat">
            <div class="profile-stat-value" style="color:var(--danger)">${money(pendingDeductionsTotal)}</div>
            <div class="profile-stat-label">خصومات معلّقة</div>
          </div>
          ` : ''}
          ${availability ? `
          <div class="profile-stat">
            <div class="profile-stat-value" style="color:var(--warning,#f59e0b)">${money(availability.drawn || 0)}</div>
            <div class="profile-stat-label">المسحوبات (${availability.period ? 'أسبوع ' + availability.period.label : ym})</div>
          </div>
          <div class="profile-stat">
            <div class="profile-stat-value" style="color:${(availability.available || 0) > 0 ? 'var(--accent,#3b82f6)' : 'var(--danger)'}">${money(availability.available || 0)}</div>
            <div class="profile-stat-label">المتبقي من راتب ${availability.period ? 'الأسبوع' : 'الشهر'}${availability.salary_paid ? ' (الراتب اتصرف)' : ''}</div>
          </div>
          ` : ''}
          ${(emp.repair_commission_pct > 0 || emp.repair_incentive_mode === 'target') ? `
          <div class="profile-stat" style="border-top:1px solid var(--border);padding-top:12px;margin-top:8px">
            <div class="profile-stat-value" style="color:var(--success)">${money(totalCommission)}</div>
            <div class="profile-stat-label">حوافز الصيانة (${totalCommissionTickets} جهاز)</div>
          </div>
          ` : ''}
          ${salesCommTotal > 0 ? `
          <div class="profile-stat">
            <div class="profile-stat-value" style="color:var(--success)">${money(salesCommTotal)}</div>
            <div class="profile-stat-label">عمولات المبيعات (${ym})</div>
          </div>
          ` : ''}
          ${overdueCommission > 0 ? `
          <div class="profile-stat">
            <div class="profile-stat-value" style="color:var(--warning,#f59e0b)">${money(overdueCommission)}</div>
            <div class="profile-stat-label">⚠️ عمولات شهور سابقة لسه ماتصرفتش</div>
          </div>
          ` : ''}
        </div>

        <div style="margin-top:20px;text-align:right;font-size:12px;color:var(--text-secondary)">
          <p>📞 ${emp.phone || '-'}</p>
          <p>📧 ${emp.email || '-'}</p>
          <p>🏠 ${emp.address || '-'}</p>
          <p>📅 تاريخ التعيين: ${formatDate(emp.hire_date)}</p>
        </div>
      </div>

      <div class="profile-content">
        ${(emp.linked_users_count === 0 && ((emp.sales_commission_pct || 0) > 0 || (emp.monthly_target || 0) > 0)) ? `
        <div style="margin-bottom:14px;padding:12px 14px;border-radius:10px;background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.35);font-size:13px;font-weight:600">
          ⚠️ الموظف عنده حوافز مبيعات لكن مفيش حساب مستخدم مربوط بيه — مبيعاته مش هتتحسب له.
          اربط حسابه من صفحة المستخدمين أو من زرار تعديل الموظف.
        </div>
        ` : ''}
        ${(salesSummary && (salesSummary.target?.target_amount || 0) > 0) ? (() => {
          const t = salesSummary.target;
          const pct = Math.min(100, t.achieved_pct || 0);
          const hit = t.achieved >= t.target_amount;
          return `
        <div style="margin-bottom:14px;padding:14px;border-radius:12px;background:var(--bg-tertiary,rgba(255,255,255,0.03));border:1px solid var(--border)">
          <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:700;margin-bottom:8px">
            <span>🎯 تارجت المبيعات${scopeLabel(t.scope)} — ${ym}</span>
            <span>${money(t.achieved)} / ${money(t.target_amount)} ج.م (${t.achieved_pct}%)</span>
          </div>
          <div style="height:10px;border-radius:6px;background:var(--bg-primary,rgba(0,0,0,0.25));overflow:hidden">
            <div style="height:100%;width:${pct}%;border-radius:6px;background:${hit ? 'linear-gradient(90deg,#10b981,#059669)' : 'linear-gradient(90deg,#3b82f6,#2563eb)'}"></div>
          </div>
          ${hit ? `<div style="font-size:12px;color:var(--success);margin-top:6px;font-weight:700">✅ التارجت متحقق — المكافأة المتوقعة: ${money(t.projected_bonus)} ج.م</div>`
                : `<div style="font-size:12px;color:var(--text-secondary);margin-top:6px">باقي ${money(Math.max(0, t.target_amount - t.achieved))} ج.م لتحقيق التارجت</div>`}
        </div>`;
        })() : ''}
        ${(emp.repair_incentive_mode === 'target' && (emp.repair_target_count || 0) > 0) ? (() => {
          const N = emp.repair_target_count;
          const n = totalCommissionTickets;
          const pct = Math.min(100, Math.round((n / N) * 100));
          const hit = n >= N;
          return `
        <div style="margin-bottom:14px;padding:14px;border-radius:12px;background:var(--bg-tertiary,rgba(255,255,255,0.03));border:1px solid var(--border)">
          <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:700;margin-bottom:8px">
            <span>🔧 تارجت الصيانة (عدد الأجهزة) — ${ym}</span>
            <span>${n} / ${N} جهاز (${pct}%)</span>
          </div>
          <div style="height:10px;border-radius:6px;background:var(--bg-primary,rgba(0,0,0,0.25));overflow:hidden">
            <div style="height:100%;width:${pct}%;border-radius:6px;background:${hit ? 'linear-gradient(90deg,#10b981,#059669)' : 'linear-gradient(90deg,#3b82f6,#2563eb)'}"></div>
          </div>
          ${hit ? `<div style="font-size:12px;color:var(--success);margin-top:6px;font-weight:700">✅ التارجت متحقق — كل جهاز زيادة عليه حافز ${emp.repair_over_incentive_type === 'percent' ? emp.repair_over_incentive_value + '% من الأجرة' : money(emp.repair_over_incentive_value) + ' ج.م'}</div>`
                : `<div style="font-size:12px;color:var(--text-secondary);margin-top:6px">باقي ${N - n} جهاز لتحقيق التارجت ومكافأة ${money(emp.repair_target_reward)} ج.م</div>`}
        </div>`;
        })() : ''}
        <div class="table-wrapper">
          <h4 style="padding:16px;margin:0;border-bottom:1px solid var(--border)">📜 آخر الرواتب</h4>
          <table>
            <thead>
              <tr>
                <th>الشهر</th>
                <th>الأساسي</th>
                <th>الإضافات</th>
                <th>الخصومات</th>
                <th>الصافي</th>
              </tr>
            </thead>
            <tbody>
              ${empSalaries.slice(0, 5).map(s => `
                <tr>
                  <td>${salaryPeriodText(s)}</td>
                  <td>${money(s.base_salary || 0)}</td>
                  <td style="color:var(--success)" title="بدلات + مكافآت + عمولة صيانة + عمولة مبيعات + مكافأة تارجت">${money((s.allowances || 0) + (s.bonus || 0) + (s.repair_commission || 0) + (s.sales_commission || 0) + (s.target_bonus || 0))}</td>
                  <td style="color:var(--danger)">${money((s.deductions || 0) + (s.advance_deduction || 0))}</td>
                  <td><strong>${money(s.net_salary || 0)}</strong></td>
                </tr>
              `).join('') || '<tr><td colspan="5" style="text-align:center;padding:20px">لا توجد رواتب</td></tr>'}
            </tbody>
          </table>
        </div>

        <div class="table-wrapper" style="margin-top:16px">
          <h4 style="padding:16px;margin:0;border-bottom:1px solid var(--border)">💳 السلف النشطة</h4>
          <table>
            <thead>
              <tr>
                <th>المبلغ</th>
                <th>تقدم الأقساط</th>
                <th>قيمة القسط</th>
                <th>المسدد</th>
                <th>المتبقي</th>
                <th>الحالة</th>
              </tr>
            </thead>
            <tbody>
              ${activeAdvances.map(a => {
                const count = a.installments_count || 1;
                const paidInst = Math.min(count, a.paid_installments != null ? a.paid_installments : Math.floor((a.paid_amount || 0) / (a.installment_amount || a.amount || 1)));
                const progPct = Math.min(100, Math.round(((a.paid_amount || 0) / (a.amount || 1)) * 100));
                return `
                <tr>
                  <td>${money(a.amount)}</td>
                  <td style="min-width:120px">
                    <div style="font-size:11px;margin-bottom:3px">${paidInst} / ${count} قسط</div>
                    <div style="height:6px;border-radius:4px;background:var(--bg-primary,rgba(0,0,0,0.25));overflow:hidden">
                      <div style="height:100%;width:${progPct}%;background:linear-gradient(90deg,#10b981,#059669)"></div>
                    </div>
                  </td>
                  <td>${count > 1 ? money(a.installment_amount || 0) : '—'}</td>
                  <td style="color:var(--success)">${money(a.paid_amount || 0)}</td>
                  <td style="color:var(--danger)">${money(a.amount - (a.paid_amount || 0))}</td>
                  <td><span class="badge badge-${a.status}">${getAdvanceStatus(a.status)}</span></td>
                </tr>
              `; }).join('') || '<tr><td colspan="6" style="text-align:center;padding:20px">لا توجد سلف نشطة</td></tr>'}
            </tbody>
            ${activeAdvances.length ? `
            <tfoot>
              <tr style="font-weight:700;background:var(--surface)">
                <td colspan="4">إجمالي المتبقي على الموظف</td>
                <td style="color:var(--danger)" colspan="2">${money(totalAdvances)}</td>
              </tr>
            </tfoot>
            ` : ''}
          </table>
        </div>

        ${(emp.repair_commission_pct > 0 || (emp.repair_incentive_mode === 'target' && emp.repair_target_count > 0)) ? `
        <div class="table-wrapper" style="margin-top:16px">
          <h4 style="padding:16px;margin:0;border-bottom:1px solid var(--border)">🔧 حوافز الصيانة - الشهر الحالي ${emp.repair_incentive_mode === 'target' && emp.repair_target_count > 0
            ? `(🎯 تارجت ${emp.repair_target_count} جهاز — حقق ${totalCommissionTickets})`
            : `(${emp.repair_commission_pct}%)`}</h4>
          <table>
            <thead>
              <tr>
                <th>رقم التذكرة</th>
                <th>الجهاز</th>
                <th>العميل</th>
                <th>أجرة الصيانة (بعد الخصم)</th>
                <th>النسبة</th>
                <th>العمولة</th>
                <th>الحالة</th>
                <th>التاريخ</th>
              </tr>
            </thead>
            <tbody>
              ${empCommissions.map(c => {
                const base = (c.commission_base != null && c.commission_base !== 0) ? c.commission_base : c.ticket_cost;
                const isReversal = c.entry_type === 'reversal';
                const isReversed = c.status === 'reversed';
                const isTargetReward = c.entry_type === 'target_reward';
                const withinTarget = c.entry_type === 'commission' && (c.commission_amount || 0) === 0 && (c.note || '').includes('ضمن التارجت');
                const stLabel = c.status === 'paid' ? 'مصروفة' : c.status === 'reversed' ? 'معكوسة' : isReversal ? 'خصم مرتجع' : withinTarget ? (c.note || 'ضمن التارجت') : 'مستحقة';
                const stColor = c.status === 'paid' ? 'var(--text-secondary)' : c.status === 'reversed' ? 'var(--danger)' : isReversal ? 'var(--danger)' : withinTarget ? 'var(--text-secondary)' : 'var(--warning)';
                const amtColor = (c.commission_amount < 0) ? 'var(--danger)' : (isReversed || withinTarget ? 'var(--text-secondary)' : 'var(--success)');
                if (isTargetReward) {
                  return `
                <tr${isReversed ? ' style="opacity:.6;text-decoration:line-through"' : ' style="background:rgba(16,185,129,0.06)"'}>
                  <td colspan="3">🎯 ${c.note || 'مكافأة تحقيق التارجت'}</td>
                  <td>-</td>
                  <td>-</td>
                  <td style="color:${amtColor};font-weight:700">${money(c.commission_amount)}</td>
                  <td><span style="color:${stColor};font-size:11px">${c.status === 'paid' ? 'مصروفة' : c.status === 'reversed' ? 'معكوسة' : 'مستحقة'}</span></td>
                  <td>${formatDate(c.created_at)}</td>
                </tr>`;
                }
                return `
                <tr${isReversed ? ' style="opacity:.6;text-decoration:line-through"' : ''}>
                  <td>${c.ticket_no || '#' + c.ticket_id}</td>
                  <td>${c.device_brand || ''} ${c.device_model || ''}</td>
                  <td>${c.customer_name || '-'}</td>
                  <td>${money(base)}</td>
                  <td>${c.commission_pct ? c.commission_pct + '%' : '-'}</td>
                  <td style="color:${amtColor};font-weight:700">${money(c.commission_amount)}</td>
                  <td><span style="color:${stColor};font-size:11px">${stLabel}</span></td>
                  <td>${formatDate(c.created_at)}</td>
                </tr>
              `; }).join('') || '<tr><td colspan="8" style="text-align:center;padding:20px">لا توجد عمولات هذا الشهر</td></tr>'}
            </tbody>
            ${empCommissions.length > 0 ? `
            <tfoot>
              <tr style="font-weight:700;background:var(--surface)">
                <td colspan="3">صافي المستحق (${totalCommissionTickets} جهاز)</td>
                <td>${money(empCommissions.filter(c => c.status !== 'reversed').reduce((s,c) => s + ((c.commission_base != null && c.commission_base !== 0) ? c.commission_base : c.ticket_cost), 0))}</td>
                <td>-</td>
                <td style="color:var(--success)" colspan="2">${money(totalCommission)}</td>
                <td></td>
              </tr>
            </tfoot>
            ` : ''}
          </table>
        </div>
        ` : ''}
      </div>
    </div>
  `;

  document.getElementById('profileContent').innerHTML = content;
  document.getElementById('profileModal').classList.add('active');
}

function closeProfileModal() {
  document.getElementById('profileModal').classList.remove('active');
}

// ═══════════════════════════════════════════════════════════════
// 📑 كشف حساب الموظف — كل الأرقام من `employee-statement` (endpoint واحد)
// الكلاينت **مايحسبش** مجاميع: الكاش الخارج والمستحق والمتبقي على السلف
// كلهم جايين محسوبين، عشان الكشف وحارس كاب السلف مايقولوش رقمين مختلفين.
// ═══════════════════════════════════════════════════════════════
let _esEmpId = null;

async function openEmpStatement(id) {
  _esEmpId = id;
  document.getElementById('esFrom').value = '';
  document.getElementById('esTo').value = '';
  document.getElementById('empStatementModal').classList.add('active');
  await reloadEmpStatement();
}

function closeEmpStatement() {
  document.getElementById('empStatementModal').classList.remove('active');
  _esEmpId = null;
}

async function clearEmpStatementRange() {
  document.getElementById('esFrom').value = '';
  document.getElementById('esTo').value = '';
  await reloadEmpStatement();
}

async function reloadEmpStatement() {
  if (!_esEmpId) return;
  const qs = new URLSearchParams({ id: String(_esEmpId) });
  const f = document.getElementById('esFrom').value;
  const t = document.getElementById('esTo').value;
  if (f) qs.set('from', f);
  if (t) qs.set('to', t);

  try {
    const res = await fetch('elos-db://employee-statement?' + qs.toString());
    if (!res.ok) throw new Error(await res.text());
    const d = await res.json();

    document.getElementById('esName').textContent = d.employee.name || '';

    const card = (title, value, hint, color) => `
      <div style="background:var(--bg-tertiary);border:1px solid var(--border);border-radius:12px;padding:12px 14px">
        <div style="font-size:12px;color:var(--text-secondary);margin-bottom:4px">${title}</div>
        <div style="font-size:18px;font-weight:800${color ? ';color:' + color : ''}">${value}</div>
        ${hint ? `<div style="font-size:11px;opacity:.65;margin-top:3px">${hint}</div>` : ''}
      </div>`;

    const c = d.summary.cash_out, a = d.summary.accrued_due, cm = d.summary.current_month;
    document.getElementById('esSummary').innerHTML =
      card('💸 كاش خرج للموظف', money(c.total),
           `رواتب ${money(c.salaries_paid)} · سلف ${money(c.advances_disbursed)}`, 'var(--danger)') +
      card('⏳ مستحق لسه ما اتصرفش', money(a.total),
           `عمولات ${money(a.pending_tech_commissions + a.pending_sales_commissions)} · مكافآت ${money(a.pending_bonuses)} · خصومات ${money(a.pending_deductions)}`,
           'var(--warning)') +
      card('🔁 متبقي على السلف', money(d.summary.advances_outstanding), 'رصيد حالي — مش متأثر بالفترة') +
      (cm ? card(cm.period ? `💵 متاح للسحب الأسبوع ده (${cm.period.label})` : '💵 متاح للسحب الشهر ده', money(cm.available),
                 `استحقاق ${money(cm.entitlement)} · مسحوب ${money(cm.drawn)}`, 'var(--success)') : '');

    document.getElementById('esNote').textContent = d.note || '';

    const KIND_COLOR = { salary: 'var(--danger)', advance: 'var(--danger)', deduction: 'var(--danger)' };
    const body = document.getElementById('esBody');
    if (!d.rows.length) {
      body.innerHTML = `<tr><td colspan="5" class="empty-state">مفيش حركات في الفترة دي</td></tr>`;
    } else {
      body.innerHTML = d.rows.map(r => `
        <tr>
          <td>${String(r.at || '').slice(0, 16)}</td>
          <td><strong>${r.label}</strong></td>
          <td>${r.ref ? escapeHtml(String(r.ref)) : '—'}</td>
          <td><span class="badge badge-${r.nature === 'cash' ? 'approved' : 'pending'}">${r.nature === 'cash' ? 'نقدي' : 'استحقاق'}</span></td>
          <td style="font-weight:700${KIND_COLOR[r.kind] ? ';color:' + KIND_COLOR[r.kind] : ''}">${r.sign < 0 ? '−' : ''}${money(r.amount)}</td>
        </tr>`).join('');
    }
    if (window.lucide?.createIcons) window.lucide.createIcons();   // نداء واحد مجمّع
  } catch (e) {
    Logger.error('employee statement:', e);
    showToast('تعذّر تحميل كشف الحساب', 'error');
  }
}

function printEmpStatement() {
  const modal = document.getElementById('empStatementModal');
  const w = window.open('', '_blank');
  // من غير وسم الترويسة (h-e-a-d) — المتصفح بيعمله لوحده.
  // (الملف ده بيتقدّم كـ.js فشيم بيئة الفحص مابيلمسوش — الفخ بيضرب في صفحات
  //  الـfragment اللي السكربت جواها inline. النمط متبع هنا للاتساق بس.)
  w.document.write(`<html dir="rtl"><meta charset="utf-8"><title>كشف حساب موظف</title>
    <style>body{font-family:Tahoma,Arial;padding:18px}table{width:100%;border-collapse:collapse}
    th,td{border:1px solid #999;padding:6px;font-size:12px;text-align:center}
    h2{margin:0 0 10px}.sum{margin:10px 0;font-size:13px;line-height:1.8}</style>
    <h2>كشف حساب: ${escapeHtml(document.getElementById('esName').textContent)}</h2>
    <div class="sum">${modal.querySelector('#esSummary').innerText.replace(/\n+/g, ' · ')}</div>
    ${modal.querySelector('#esTable').outerHTML}`);
  w.document.close();
  w.print();
}

// ═══════════════════════════════════════════════════════════════
// 💰 SALARY MODAL
// ═══════════════════════════════════════════════════════════════
function openSalaryModal() {
  document.getElementById('salaryModalTitle').textContent = 'إضافة راتب';
  document.getElementById('salaryForm').reset();
  document.getElementById('salaryId').value = '';
  document.getElementById('salaryHoursInfo').style.display = 'none';

  const now = new Date();
  document.getElementById('salaryMonth').value = String(now.getMonth() + 1).padStart(2, '0');
  document.getElementById('salaryYear').value = now.getFullYear();
  // 📅 الأسبوع بيتحدد لما الموظف الأسبوعي يتختار (آخر أسبوع خلص)
  _salaryWeek = null;
  _salaryWeekTaken = null;
  applySalaryPeriodMode(null);

  updateMidMonthWarning();
  calculateSalary();
  document.getElementById('salaryModal').classList.add('active');
}

// ═══════════════════════════════════════════════════════════════
// 📅 اختيار أسبوع الراتب (الموظف الأسبوعي)
// ═══════════════════════════════════════════════════════════════
let _salaryWeek = null;       // { start, end } الأسبوع المختار
let _salaryWeekTaken = null;  // صف راتب متسجل للأسبوع ده (أو متداخل معاه) — بيمنع الحفظ
let _salaryWeekEmpRows = [];  // رواتب الموظف الأسبوعية (للتعليم «متسجل له»)

/** إظهار الشهر أو الأسبوع حسب دورة الموظف المختار */
function applySalaryPeriodMode(emp) {
  const weekly = isWeeklyEmp(emp);
  const mg = document.getElementById('salaryMonthGroup');
  const wg = document.getElementById('salaryWeekGroup');
  if (mg) mg.style.display = weekly ? 'none' : '';
  if (wg) wg.style.display = weekly ? '' : 'none';
  if (!weekly) { _salaryWeekTaken = null; setSalarySubmitBlocked(false); }
}

function setSalarySubmitBlocked(blocked) {
  const btn = document.querySelector('#salaryForm button[type="submit"]');
  if (btn) { btn.disabled = !!blocked; btn.style.opacity = blocked ? '0.5' : ''; }
}

/** رسم الأسبوع المختار + هل متسجل له راتب */
function renderSalaryWeek() {
  const W = window.ElosPayWeek;
  const lbl = document.getElementById('salaryWeekLabel');
  const st = document.getElementById('salaryWeekStatus');
  const hidden = document.getElementById('salaryWeekStart');
  if (!W || !_salaryWeek) { if (lbl) lbl.textContent = '—'; return; }
  if (hidden) hidden.value = _salaryWeek.start;
  if (lbl) lbl.innerHTML = `${escapeHtml(W.rangeLabel(_salaryWeek.start, _salaryWeek.end))}<br><span style="font-weight:400;font-size:11px;color:var(--text-secondary)">${escapeHtml(W.label(_salaryWeek.start, _salaryWeek.end))}</span>`;
  _salaryWeekTaken = _salaryWeekEmpRows.find(r =>
    r.payment_status !== 'cancelled' && W.overlaps(r.period_start, r.period_end, _salaryWeek.start, _salaryWeek.end)) || null;
  if (st) {
    if (_salaryWeekTaken) {
      const same = _salaryWeekTaken.period_start === _salaryWeek.start;
      st.innerHTML = `<span style="color:var(--danger);font-weight:700">⛔ ${same ? 'الأسبوع ده متسجل له راتب بالفعل' : 'متداخل مع راتب أسبوع ' + escapeHtml(W.label(_salaryWeekTaken.period_start, _salaryWeekTaken.period_end))}` +
        ` (${_salaryWeekTaken.payment_status === 'paid' ? 'مصروف' : 'معلّق'}) — احذفه الأول لو عايز تعيد حسابه</span>`;
    } else {
      const today = localYmd();
      st.innerHTML = _salaryWeek.end >= today
        ? '<span style="color:var(--warning)">⚠️ الأسبوع ده لسه ماخلصش — أي عمولة تتسجل بعد الحفظ هتترحّل للأسبوع الجاي</span>'
        : '<span style="color:var(--success)">✅ مفيش راتب متسجل للأسبوع ده</span>';
    }
  }
  setSalarySubmitBlocked(!!_salaryWeekTaken);
}

/** ▶/◀ — أسبوع لورا أو لقدام، وبعدها إعادة حساب البيانات للأسبوع الجديد */
async function shiftSalaryWeek(delta) {
  const W = window.ElosPayWeek;
  if (!W || !_salaryWeek) return;
  _salaryWeek = W.shiftWeek(_salaryWeek.start, delta, payWeekStart());
  await loadEmployeeSalaryData({ keepWeek: true });
}
window.shiftSalaryWeek = shiftSalaryWeek;

// دالة حساب الراتب تلقائياً لجميع الموظفين
async function openCalculateSalaryModal() {
  // نفس تنبيه updateMidMonthWarning بس للمسار الجماعي (بيشتغل على الشهر الجاري دايماً)
  const nowChk = new Date();
  const daysLeft = new Date(nowChk.getFullYear(), nowChk.getMonth() + 1, 0).getDate() - nowChk.getDate();
  const midMonthNote = daysLeft > 0
    ? `\n\n⚠️ لسه فاضل ${arabicDays(daysLeft)} على نهاية الشهر — ` +
      'أي عمولة أو حافز يتسجّل بعد كده هيترحّل لراتب الشهر الجاي.'
    : '';

  // 📅 كل موظف بدورته: الشهري للشهر الجاري، والأسبوعي لآخر أسبوع خلص
  const W = window.ElosPayWeek;
  if (W && W.ready) { try { await W.ready; } catch (e) {} }
  const bulkWeek = W ? W.lastCompletedWeek(localYmd(), payWeekStart()) : null;
  const hasWeekly = employees.some(e => e.status === 'active' && isWeeklyEmp(e));
  const weeklyNote = (hasWeekly && bulkWeek)
    ? `\n• الموظفين الأسبوعيين: بيتحسب لهم آخر أسبوع خلص (${W.label(bulkWeek.start, bulkWeek.end)})`
    : '';

  const confirmed = await showConfirm(
    'هل تريد حساب الرواتب تلقائياً لجميع الموظفين النشطين لهذا الشهر؟\n\n' +
    '• الموظفين بالراتب الشهري: سيتم استخدام الراتب الأساسي\n' +
    '• الموظفين بالراتب بالساعة: سيتم الحساب من الحضور الفعلي\n' +
    '• سيتم خصم السلف النشطة تلقائياً\n' +
    '• سيتم تخطي الموظفين الذين لديهم راتب مسجل بالفعل' +
    weeklyNote + midMonthNote,
    'حساب',
    'إلغاء',
    'warning'
  );

  if (!confirmed) return;

  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const year = now.getFullYear();

  showToast('جاري حساب الرواتب... يرجى الانتظار', 'warning');

  try {
    // جلب جميع الموظفين النشطين
    const activeEmployees = employees.filter(e => e.status === 'active');

    if (activeEmployees.length === 0) {
      showToast('لا يوجد موظفين نشطين', 'error');
      return;
    }

    let calculatedCount = 0;
    let errorCount = 0;
    // ✅ أسباب التخطي بالتفصيل — "تم تخطي X" لوحدها كانت محيّرة للعملاء
    const skippedExisting = []; // عنده راتب متسجل بالفعل للشهر ده
    const skippedEmpty = [];    // مفيش أساسي ولا عمولة (أو مفيش حضور للراتب بالساعة)
    const skippedConfirm = [];  // 🔁 تحويل شهري↔أسبوعي محتاج تأكيد — مايتعملش جماعي

    // تحديث قائمة السلف والرواتب
    await loadAdvances();
    await loadSalaries();

    for (const emp of activeEmployees) {
      try {
        // 📅 فترة الموظف ده: أسبوع للأسبوعي، والشهر الجاري للشهري (زي ما كان)
        const wk = (isWeeklyEmp(emp) && bulkWeek) ? bulkWeek : null;
        if (isWeeklyEmp(emp) && !wk) { errorCount++; continue; }

        // التحقق من وجود راتب لهذا الشهر (أو الأسبوع) — السيرفر هو الحارس الأخير (409)
        const existingSalary = salaries.find(s =>
          s.employee_id === emp.id && (wk
            ? (s.period_type === 'week' && s.period_start === wk.start)
            : (s.month === month && s.year === year && s.period_type !== 'week'))
        );

        if (existingSalary) {
          skippedExisting.push(emp.name);
          continue; // تخطي إذا كان الراتب موجوداً
        }

        let baseSalary = 0;
        let salaryNotes = '';

        // حساب الراتب حسب النوع
        if (emp.salary_type === 'hourly' && emp.hourly_rate > 0) {
          // حساب من الحضور للموظفين بالراتب بالساعة
          try {
            const attQ = wk ? `from_date=${wk.start}&to_date=${wk.end}` : `month=${year}-${month}`;
            const res = await fetch(`elos-db://employee-attendance?employee_id=${emp.id}&${attQ}&include_sessions=true`);
            if (res.ok) {
              const monthAttendance = await res.json();

              // حساب الساعات
              let totalMinutes = 0;
              let daysCount = 0;

              monthAttendance.forEach(att => {
                if (att.sessions && Array.isArray(att.sessions) && att.sessions.length > 0) {
                  att.sessions.forEach(session => {
                    totalMinutes += sessionMinutes(session.check_in, session.check_out);
                  });
                  daysCount++;
                } else if (att.check_in && att.check_out) {
                  const diff = sessionMinutes(att.check_in, att.check_out);
                  if (diff > 0) {
                    totalMinutes += diff;
                    daysCount++;
                  }
                }
              });

              const totalHours = totalMinutes / 60;
              baseSalary = totalHours * emp.hourly_rate;
              salaryNotes = `حساب تلقائي - ${totalHours.toFixed(elosDp())} ساعة × ${emp.hourly_rate} ج.م (${daysCount} يوم)`;
            }
          } catch (error) {
            Logger.error(`Error loading attendance for ${emp.id}:`, error);
          }
        } else {
          // الراتب الشهري العادي (أو الأسبوعي — الراتب المتسجل «للدورة»)
          baseSalary = emp.salary || 0;
          salaryNotes = wk ? `حساب تلقائي - راتب أسبوعي (${W.label(wk.start, wk.end)})` : 'حساب تلقائي - راتب شهري';
        }

        // ✅ جلب عمولة الصيانة الأول — عشان موظف "بالعمولة فقط" (أساسي صفر) مايتخطاش
        //    الجلب بـmonth_to: شهر الراتب + متأخرات الشهور اللي قبله (كانت بتضيع بصمت)
        let repairCommission = 0;
        try {
          const bound = wk ? `date_to=${wk.end}` : `month_to=${year}-${month}`;
          const commRes = await fetch(`elos-db://technician-commissions?employee_id=${emp.id}&${bound}&status=pending&available=1`);
          if (commRes.ok) {
            const commData = await commRes.json();
            repairCommission = commData.totalAmount || 0;
          }
        } catch (e) { /* ignore */ }

        // 💰 عمولة المبيعات المستحقة (بائعين) — نفس نمط عمولة الصيانة
        let salesCommission = 0;
        try {
          const scBound = wk ? `date_to=${wk.end}` : `month_to=${year}-${month}`;
          const scRes = await fetch(`elos-db://sales-commissions?employee_id=${emp.id}&${scBound}&status=pending&available=1`);
          if (scRes.ok) {
            const scData = await scRes.json();
            salesCommission = scData.totalAmount || 0;
          }
        } catch (e) { /* ignore */ }

        // 🎁 المكافآت المعلّقة المتاحة — بنجيبها قبل فحص التخطي عشان موظف
        //    "مكافأة فقط" (أساسي صفر) راتبه يتحسب برضه
        let bonusesSum = 0;
        let pendingBonusIds = [];
        try {
          const bRes = await fetch(`elos-db://employee-bonuses?employee_id=${emp.id}&status=pending&available=1`);
          if (bRes.ok) {
            const bList = await bRes.json();
            if (Array.isArray(bList) && bList.length) {
              bonusesSum = bList.reduce((s, b) => s + (b.amount || 0), 0);
              pendingBonusIds = bList.map(b => b.id);
            }
          }
        } catch (e) { /* ignore */ }

        if (baseSalary <= 0 && repairCommission <= 0 && salesCommission <= 0 && bonusesSum <= 0) {
          // تخطي الموظفين بدون راتب وبدون عمولة وبدون مكافآت (أو بدون حضور)
          skippedEmpty.push(emp.name);
          continue;
        }

        // البحث عن السلف النشطة لهذا الموظف (كلها — مش أول واحدة بس)
        const empAdvances = advances.filter(a =>
          a.employee_id === emp.id &&
          (a.status === 'active' || a.status === 'approved')
        );

        // ✅ قسط من كل سلفة، وكل قسط يتقفل على المتبقي من سلفته
        let advanceDeduction = 0;
        for (const adv of empAdvances) {
          const advRemaining = Math.max(0, (adv.amount || 0) - (adv.paid_amount || 0));
          advanceDeduction += Math.min(adv.installment_amount || 0, advRemaining);
        }
        advanceDeduction = elosRound(advanceDeduction);
        const allowances = emp.allowances || 0;

        // ➖ الخصومات المعلّقة المتاحة لهذا الموظف (تتحجز للراتب وتُستهلك عند الصرف)
        let deductionsSum = 0;
        let pendingDedIds = [];
        try {
          const dRes = await fetch(`elos-db://employee-deductions?employee_id=${emp.id}&status=pending&available=1`);
          if (dRes.ok) {
            const dList = await dRes.json();
            if (Array.isArray(dList) && dList.length) {
              deductionsSum = dList.reduce((s, d) => s + (d.amount || 0), 0);
              pendingDedIds = dList.map(d => d.id);
            }
          }
        } catch (e) { /* ignore */ }

        // حساب الراتب الصافي (العمولة اتجابت فوق قبل فحص التخطي)
        // 🎯 مكافأة التارجت بيحسبها السيرفر (مصدر الحقيقة) وبيضيفها على net_salary تلقائياً
        const netSalary = baseSalary + allowances + bonusesSum + repairCommission + salesCommission - advanceDeduction - deductionsSum;

        // إضافة الراتب
        const salaryData = {
          employee_id: emp.id,
          month: month,
          year: year,
          base_salary: baseSalary,
          allowances: allowances,
          bonus: bonusesSum,
          overtime: 0,
          repair_commission: repairCommission,
          sales_commission: salesCommission,
          absence_deduction: 0,
          deductions: deductionsSum,
          advance_deduction: advanceDeduction,
          insurance: 0,
          net_salary: Math.max(0, netSalary), // التأكد من عدم وجود قيمة سالبة
          notes: salaryNotes + (repairCommission > 0 ? ` - عمولة صيانة: ${money(repairCommission)} ج.م` : '') + (salesCommission > 0 ? ` - عمولة مبيعات: ${money(salesCommission)} ج.م` : '') + (bonusesSum > 0 ? ` - مكافآت: ${money(bonusesSum)} ج.م` : '') + (advanceDeduction > 0 ? ` - خصم سلفة: ${money(advanceDeduction)} ج.م` : '') + (deductionsSum > 0 ? ` - خصومات: ${money(deductionsSum)} ج.م` : ''),
          status: 'pending',
          deduction_ids: pendingDedIds,  // بتتحجز للراتب المعلّق، وتُستهلك فعلياً عند الصرف
          bonus_ids: pendingBonusIds     // 🎁 نفس النظام للمكافآت
        };
        if (wk) { salaryData.period_type = 'week'; salaryData.period_start = wk.start; }

        const addRes = await fetch('elos-db://employee-salary-add', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(salaryData)
        });

        if (addRes.ok) {
          calculatedCount++;
        } else if (addRes.status === 409) {
          // راتب موجود بالفعل على السيرفر (اتضاف من جهاز تاني مثلاً) → تخطي مش خطأ
          // 🔁 أو تحويل شهري↔أسبوعي محتاج تأكيد — بيتعمل من «إضافة راتب» لوحده
          const d409 = await addRes.json().catch(() => ({}));
          if (d409.needs_confirm) skippedConfirm.push(emp.name);
          else skippedExisting.push(emp.name);
        } else {
          const errorText = await addRes.text();
          Logger.error(`Error adding salary for ${emp.id}:`, errorText);
          errorCount++;
        }
      } catch (error) {
        Logger.error(`Error calculating salary for employee ${emp.id}:`, error);
        errorCount++;
      }
    }

    await loadSalaries();
    await loadDeductions();
    await loadStats();

    // ✅ رسالة مفصّلة — بتقول مين اتخطى وليه بدل رقم مبهم
    const nameList = (arr) => arr.length <= 3 ? ` (${arr.join('، ')})` : ` (${arr.slice(0, 3).join('، ')} +${arr.length - 3})`;
    let message = `تم حساب ${calculatedCount} راتب`;
    if (skippedExisting.length > 0) message += ` • ${skippedExisting.length} عنده راتب متسجل بالفعل للشهر ده${nameList(skippedExisting)} — احذفه الأول لو عايز تعيد حسابه`;
    if (skippedEmpty.length > 0) message += ` • ${skippedEmpty.length} مفيش له أساسي ولا عمولة${nameList(skippedEmpty)} — راجع بيانات الموظف`;
    if (skippedConfirm.length > 0) message += ` • ${skippedConfirm.length} اتغيرت دورة راتبه والفترة متداخلة مع راتب متسجل${nameList(skippedConfirm)} — احسبه لوحده من «إضافة راتب»`;
    if (errorCount > 0) message += ` • ${errorCount} خطأ`;

    showToast(message, calculatedCount > 0 ? 'success' : (skippedExisting.length + skippedEmpty.length + skippedConfirm.length > 0 ? 'warning' : 'error'));
  } catch (error) {
    Logger.error('Error in calculate salary modal:', error);
    showToast('حدث خطأ أثناء حساب الرواتب', 'error');
  }
}

function closeSalaryModal() {
  document.getElementById('salaryModal').classList.remove('active');
}

async function loadEmployeeSalaryData() {
  const empId = document.getElementById('salaryEmployeeId').value;
  if (!empId) {
    document.getElementById('salaryHoursInfo').style.display = 'none';
    applySalaryPeriodMode(null);
    return;
  }

  const emp = employees.find(e => e.id == empId);
  if (!emp) {
    document.getElementById('salaryHoursInfo').style.display = 'none';
    applySalaryPeriodMode(null);
    return;
  }

  const month = document.getElementById('salaryMonth').value;
  const year = document.getElementById('salaryYear').value;

  // 📅 الموظف الأسبوعي: الفترة أسبوع (الافتراضي آخر أسبوع خلص — وبيفضل
  //    محفوظ لو قلبت لموظف أسبوعي تاني). كل الأرقام تحت بتتجاب للأسبوع ده.
  applySalaryPeriodMode(emp);
  let wk = null;
  const W = window.ElosPayWeek;
  if (isWeeklyEmp(emp) && W) {
    if (W.ready) { try { await W.ready; } catch (e) {} }
    if (!_salaryWeek) _salaryWeek = W.lastCompletedWeek(localYmd(), payWeekStart());
    wk = _salaryWeek;
    try {
      const r = await fetch(`elos-db://employee-salaries?employee_id=${emp.id}`);
      const list = r.ok ? await r.json() : [];
      _salaryWeekEmpRows = (Array.isArray(list) ? list : (list.rows || [])).filter(x => W.isWeekRow(x));
    } catch (e) { _salaryWeekEmpRows = []; }
    renderSalaryWeek();
  }
  // الحضور: شهر الراتب — أو أيام الأسبوع بس للموظف الأسبوعي
  const attQuery = wk ? `from_date=${wk.start}&to_date=${wk.end}` : `month=${year}-${month}`;

  // إخفاء/إظهار معلومات الساعات
  const hoursInfoDiv = document.getElementById('salaryHoursInfo');

  // إذا كان الراتب بالساعة، حساب الراتب بناءً على الحضور
  if (emp.salary_type === 'hourly' && emp.hourly_rate > 0) {
    hoursInfoDiv.style.display = 'block';
    hoursInfoDiv.innerHTML = '<div style="padding:12px;background:var(--bg-tertiary);border-radius:8px;margin-bottom:12px"><div style="color:var(--text-secondary);font-size:11px">جاري حساب الساعات من الحضور...</div></div>';

    try {
      // جلب الحضور للشهر المحدد (أو للأسبوع)
      const res = await fetch(`elos-db://employee-attendance?employee_id=${empId}&${attQuery}&include_sessions=true`);
      if (res.ok) {
        const monthAttendance = await res.json();

        // حساب إجمالي الساعات
        let totalMinutes = 0;
        let daysCount = 0;

        monthAttendance.forEach(att => {
          if (att.sessions && Array.isArray(att.sessions) && att.sessions.length > 0) {
            att.sessions.forEach(session => {
              totalMinutes += sessionMinutes(session.check_in, session.check_out);
            });
            daysCount++;
          } else if (att.check_in && att.check_out) {
            // الطريقة القديمة
            const diff = sessionMinutes(att.check_in, att.check_out);
            if (diff > 0) {
              totalMinutes += diff;
              daysCount++;
            }
          }
        });

        // حساب الراتب بناءً على الساعات
        const totalHours = totalMinutes / 60;
        const calculatedSalary = totalHours * emp.hourly_rate;

        document.getElementById('salaryBaseSalary').value = calculatedSalary.toFixed(elosDp());
        document.getElementById('salaryOvertime').value = 0;

        // عرض معلومات الساعات
        const hoursDisplay = totalHours.toFixed(elosDp());
        const hoursText = hoursDisplay.replace('.', 'س ') + 'د';
        hoursInfoDiv.innerHTML = `
          <div style="padding:12px;background:var(--bg-tertiary);border-radius:8px;margin-bottom:12px;border:1px solid var(--accent)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <span style="color:var(--text-secondary);font-size:11px">📊 ملخص الحضور</span>
              <span style="color:var(--accent);font-weight:bold">${hoursText}</span>
            </div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;font-size:10px;color:var(--text-secondary)">
              <div>عدد الأيام: <strong style="color:var(--text-primary)">${daysCount}</strong></div>
              <div>إجمالي الساعات: <strong style="color:var(--text-primary)">${hoursDisplay}</strong></div>
              <div>معدل الساعة: <strong style="color:var(--text-primary)">${money(emp.hourly_rate)} ج.م</strong></div>
            </div>
            <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);font-size:11px">
              <span style="color:var(--text-secondary)">الراتب المحسوب:</span>
              <strong style="color:var(--success);font-size:14px;margin-right:8px">${money(calculatedSalary)} ج.م</strong>
            </div>
          </div>
        `;
      } else {
        hoursInfoDiv.innerHTML = '<div style="padding:12px;background:var(--bg-tertiary);border-radius:8px;margin-bottom:12px;color:var(--warning)">⚠️ لم يتم العثور على بيانات حضور لهذا الشهر</div>';
        document.getElementById('salaryBaseSalary').value = emp.salary || 0;
      }
    } catch (error) {
      Logger.error('Error loading attendance for salary calculation:', error);
      hoursInfoDiv.innerHTML = '<div style="padding:12px;background:var(--bg-tertiary);border-radius:8px;margin-bottom:12px;color:var(--danger)">❌ خطأ في حساب الساعات</div>';
      document.getElementById('salaryBaseSalary').value = emp.salary || 0;
    }
  } else {
    // الراتب الشهري العادي
    hoursInfoDiv.style.display = 'none';
    document.getElementById('salaryBaseSalary').value = emp.salary || 0;
  }

  document.getElementById('salaryAllowances').value = emp.allowances || 0;

  // Check for active advances — بجلب حيّ عشان السلفة اللي اتصرفت لسه تتحسب
  let activeAdvances = advances.filter(a => a.employee_id == empId && a.status === 'active');
  try {
    const advRes = await fetch(`elos-db://employee-advances?employee_id=${empId}&status=active`);
    if (advRes.ok) {
      const list = await advRes.json();
      if (Array.isArray(list)) activeAdvances = list;
    }
  } catch (e) {}
  // ✅ قسط من كل سلفة نشطة (مش أول واحدة بس)، وكل قسط يتقفل على المتبقي من سلفته
  let advanceValue = 0;
  for (const adv of activeAdvances) {
    const advRemaining = Math.max(0, (adv.amount || 0) - (adv.paid_amount || 0));
    advanceValue += Math.min(adv.installment_amount || 0, advRemaining);
  }
  advanceValue = elosRound(advanceValue);
  document.getElementById('salaryAdvanceDeduction').value = advanceValue;

  // ➖ خصومات معلّقة متاحة للموظف → تتجمّع في "خصومات أخرى"، وتتحجز للراتب عند الحفظ
  //    وتُستهلك فعلياً عند الصرف (مش عند الحساب).
  _pendingDeductionIds = [];
  try {
    const dRes = await fetch(`elos-db://employee-deductions?employee_id=${empId}&status=pending&available=1`);
    if (dRes.ok) {
      const dList = await dRes.json();
      if (Array.isArray(dList) && dList.length) {
        _pendingDeductionIds = dList.map(d => d.id);
        document.getElementById('salaryDeductions').value = dList.reduce((s, d) => s + (d.amount || 0), 0);
      }
    }
  } catch (e) {}

  // 🎁 مكافآت معلّقة متاحة → تتجمّع في بند "الحوافز/المكافآت" وتتحجز للراتب عند الحفظ
  _pendingBonusIds = [];
  try {
    const bRes = await fetch(`elos-db://employee-bonuses?employee_id=${empId}&status=pending&available=1`);
    if (bRes.ok) {
      const bList = await bRes.json();
      if (Array.isArray(bList) && bList.length) {
        _pendingBonusIds = bList.map(b => b.id);
        document.getElementById('salaryBonus').value = bList.reduce((s, b) => s + (b.amount || 0), 0);
      }
    }
  } catch (e) {}

  // ✅ جلب عمولة الصيانة المستحقة (غير المصروفة وغير المحجوزة لراتب معلّق)
  //    بـmonth_to: شهر الراتب + متأخرات الشهور اللي قبله (كانت بتفضل pending للأبد)
  try {
    const commMonth = `${year}-${month}`;
    // 📅 الأسبوع: كل اللي ≤ آخر يوم في الأسبوع (نفس حدّ الحجز على السيرفر)
    const commBound = wk ? `date_to=${wk.end}` : `month_to=${commMonth}`;
    const commRes = await fetch(`elos-db://technician-commissions?employee_id=${empId}&${commBound}&status=pending&available=1`);
    if (commRes.ok) {
      const commData = await commRes.json();
      document.getElementById('salaryRepairCommission').value = commData.totalAmount || 0;
    } else {
      document.getElementById('salaryRepairCommission').value = 0;
    }
  } catch (e) {
    document.getElementById('salaryRepairCommission').value = 0;
  }

  // 💰 عمولة المبيعات المستحقة (بائعين) — نفس النمط
  try {
    const scMonth = `${year}-${month}`;
    const scBound = wk ? `date_to=${wk.end}` : `month_to=${scMonth}`;
    const scRes = await fetch(`elos-db://sales-commissions?employee_id=${empId}&${scBound}&status=pending&available=1`);
    const scEl = document.getElementById('salarySalesCommission');
    if (scEl) scEl.value = scRes.ok ? ((await scRes.json()).totalAmount || 0) : 0;
  } catch (e) {
    const scEl = document.getElementById('salarySalesCommission');
    if (scEl) scEl.value = 0;
  }

  // 🎯 عرض حالة التارجت (المكافأة نفسها بيحسبها السيرفر عند الحفظ — ده عرض توضيحي)
  try {
    const tInfo = document.getElementById('salaryTargetInfo');
    if (tInfo) {
      tInfo.style.display = 'none';
      // 📅 الأسبوعي: التارجت شهري — بيتقيّم في الأسبوع اللي فيه آخر يوم في الشهر بس
      let tYear = year, tMonth = parseInt(month);
      const tm = wk ? W.monthEndInRange(wk.start, wk.end) : null;
      if (wk && !tm) {
        if ((Number(emp.monthly_target) || 0) > 0) {
          const endMonth = Number(wk.end.slice(5, 7)), endYear = Number(wk.end.slice(0, 4));
          const mw = W.weekContainingMonthEnd(endYear, endMonth, payWeekStart());
          tInfo.style.display = '';
          tInfo.innerHTML = `🎯 <strong>التارجت الشهري</strong> بيتحسب مرة واحدة في أسبوع آخر الشهر (${escapeHtml(W.label(mw.start, mw.end))}) — مفيش مكافأة تارجت في الأسبوع ده`;
        }
      }
      if (tm) { tYear = tm.year; tMonth = tm.month; }
      const sumRes = (wk && !tm) ? null
        : await fetch(`elos-db://employee-sales-summary?employee_id=${empId}&year=${tYear}&month=${tMonth}`);
      if (sumRes && sumRes.ok) {
        const sum = await sumRes.json();
        const t = sum.target || {};
        if ((t.target_amount || 0) > 0) {
          const hit = t.achieved >= t.target_amount;
          tInfo.style.display = '';
          tInfo.innerHTML = `🎯 <strong>التارجت الشهري${scopeLabel(t.scope)}:</strong> ${money(t.target_amount)} ج.م — حقق <strong>${money(t.achieved)}</strong> ج.م (${t.achieved_pct}%)`
            + (hit
              ? ` ✅ <span style="color:var(--success);font-weight:700">هيضاف ${money(t.projected_bonus)} ج.م مكافأة تلقائياً عند الحفظ${wk ? ` (تارجت ${getMonthName(String(tMonth).padStart(2, '0'))} — مرة واحدة، ولو اتحسبت قبل كده مش هتتكرر)` : ''}</span>`
              : ` <span style="color:var(--text-secondary)">— التارجت لسه ماتحققش، مفيش مكافأة</span>`);
        }
      }
    }
  } catch (e) { /* عرض توضيحي فقط */ }

  updateMidMonthWarning();
  calculateSalary();
}

// تمييز العدد بالعربي: 1 مفرد، 2 مثنى، 3–10 جمع، 11+ مفرد منصوب
function arabicDays(n) {
  if (n === 1) return 'يوم واحد';
  if (n === 2) return 'يومين';
  return n <= 10 ? `${n} أيام` : `${n} يوم`;
}

// ⚠️ تنبيه عمل الراتب قبل ما الشهر يخلص.
//    الراتب بيحجز العمولات المعلّقة لشهر الراتب وما قبله بس (db.js — حجز
//    العمولات المستحقة)، فأي عمولة تتسجّل بعد الحفظ بتترحّل للشهر اللي بعده.
//    عميل عمل راتب يوليو يوم 26/7 فطلعت 6 عمولات (575 ج.م) في راتب أغسطس
//    وحصل لبس. التنبيه ده بيوضح ده قبل الحفظ.
function updateMidMonthWarning() {
  const box = document.getElementById('salaryMidMonthWarn');
  if (!box) return;
  // 📅 الموظف الأسبوعي: التنبيه بتاعه تحت الأسبوع نفسه (renderSalaryWeek)
  if (document.getElementById('salaryWeekGroup')?.style.display !== 'none' && _salaryWeek) {
    box.style.display = 'none';
    return;
  }

  const month = parseInt(document.getElementById('salaryMonth')?.value, 10);
  const year = parseInt(document.getElementById('salaryYear')?.value, 10);
  if (!month || !year) { box.style.display = 'none'; return; }

  const now = new Date();
  // التنبيه يخص الشهر الجاري بس — الشهور اللي فاتت خلصت، واللي جاية مقصودة
  if (year !== now.getFullYear() || month !== now.getMonth() + 1) {
    box.style.display = 'none';
    return;
  }

  const lastDay = new Date(year, month, 0).getDate();   // اليوم 0 من الشهر الجاي = آخر يوم في الحالي
  const remaining = lastDay - now.getDate();
  if (remaining <= 0) { box.style.display = 'none'; return; }

  const dayWord = arabicDays(remaining);
  box.style.display = 'block';
  box.innerHTML = `
    <div style="padding:12px;background:var(--bg-tertiary);border-radius:8px;margin-bottom:12px;border:1px solid var(--warning)">
      <div style="color:var(--warning);font-weight:700;font-size:12px;margin-bottom:6px">
        ⚠️ لسه فاضل ${dayWord} على نهاية الشهر
      </div>
      <div style="color:var(--text-secondary);font-size:11px;line-height:1.7">
        أي عمولة أو حافز يتسجّل <strong>بعد</strong> ما تحفظ الراتب ده مش هيدخل فيه —
        هيترحّل تلقائياً لراتب الشهر الجاي (مش هيضيع على الموظف).
        <br>لو مستني تذاكر تتقفل، الأفضل تعمل الراتب بعد يوم ${lastDay}/${String(month).padStart(2, '0')}.
      </div>
    </div>`;
}

function calculateSalary() {
  const base = parseFloat(document.getElementById('salaryBaseSalary').value) || 0;
  const allowances = parseFloat(document.getElementById('salaryAllowances').value) || 0;
  const bonus = parseFloat(document.getElementById('salaryBonus').value) || 0;
  const overtime = parseFloat(document.getElementById('salaryOvertime').value) || 0;
  const repairCommission = parseFloat(document.getElementById('salaryRepairCommission').value) || 0;
  const salesCommission = parseFloat(document.getElementById('salarySalesCommission')?.value) || 0;

  const absenceDeduction = parseFloat(document.getElementById('salaryAbsenceDeduction').value) || 0;
  const deductions = parseFloat(document.getElementById('salaryDeductions').value) || 0;
  const advanceDeduction = parseFloat(document.getElementById('salaryAdvanceDeduction').value) || 0;
  const insurance = parseFloat(document.getElementById('salaryInsurance').value) || 0;

  const totalEarnings = base + allowances + bonus + overtime + repairCommission + salesCommission;
  const totalDeductions = absenceDeduction + deductions + advanceDeduction + insurance;
  const net = totalEarnings - totalDeductions;

  document.getElementById('totalEarnings').textContent = money(totalEarnings) + ' ج.م';
  document.getElementById('totalDeductions').textContent = money(totalDeductions) + ' ج.م';
  document.getElementById('netSalaryDisplay').textContent = money(net) + ' ج.م';
  document.getElementById('salaryNetSalary').value = net;
}

async function handleSalarySubmit(e) {
  e.preventDefault();

  const data = {
    employee_id: parseInt(document.getElementById('salaryEmployeeId').value),
    month: document.getElementById('salaryMonth').value,
    year: parseInt(document.getElementById('salaryYear').value),
    base_salary: parseFloat(document.getElementById('salaryBaseSalary').value) || 0,
    allowances: parseFloat(document.getElementById('salaryAllowances').value) || 0,
    bonus: parseFloat(document.getElementById('salaryBonus').value) || 0,
    overtime: parseFloat(document.getElementById('salaryOvertime').value) || 0,
    repair_commission: parseFloat(document.getElementById('salaryRepairCommission').value) || 0,
    sales_commission: parseFloat(document.getElementById('salarySalesCommission')?.value) || 0,
    absence_deduction: parseFloat(document.getElementById('salaryAbsenceDeduction').value) || 0,
    deductions: parseFloat(document.getElementById('salaryDeductions').value) || 0,
    advance_deduction: parseFloat(document.getElementById('salaryAdvanceDeduction').value) || 0,
    insurance: parseFloat(document.getElementById('salaryInsurance').value) || 0,
    net_salary: parseFloat(document.getElementById('salaryNetSalary').value) || 0,
    notes: document.getElementById('salaryNotes').value,
    status: 'pending',
    deduction_ids: _pendingDeductionIds, // بتتحجز للراتب وتُستهلك عند الصرف
    bonus_ids: _pendingBonusIds          // 🎁 مكافآت معلّقة بتتحجز وتتعلّم "اتصرفت" عند الصرف
  };

  // 📅 الموظف الأسبوعي: الفترة أسبوع (السيرفر بيحسب الشهر/السنة من آخر يوم فيه)
  const selEmp = employees.find(x => x.id === data.employee_id);
  const weekMode = isWeeklyEmp(selEmp);
  if (weekMode) {
    if (!_salaryWeek) { showToast('اختار الأسبوع الأول', 'error'); return; }
    if (_salaryWeekTaken) { showToast('الأسبوع ده متسجل له راتب بالفعل — احذفه الأول لو عايز تعيد حسابه', 'error'); return; }
    data.period_type = 'week';
    data.period_start = _salaryWeek.start;
  }

  try {
    // 1) حفظ الراتب (pending)
    const postSalary = (payload) => fetch('elos-db://employee-salary-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    let res = await postSalary(data);
    if (res.status === 409) {
      // 🔁 تحويل شهري↔أسبوعي: السيرفر بيطلب تأكيد قبل ما نفس الأيام تتدفع مرتين
      const t409 = await res.text();
      let d409; try { d409 = JSON.parse(t409); } catch { d409 = { error: t409 }; }
      if (!d409.needs_confirm) throw new Error(d409.error || 'فشل حفظ الراتب');
      const ok = await showConfirm(d409.error, 'أيوه، احسبه', 'إلغاء', 'warning');
      if (!ok) return;
      res = await postSalary({ ...data, confirm_period_overlap: true });
    }
    if (!res.ok) {
      const t = await res.text();
      let msg; try { msg = JSON.parse(t).error; } catch { msg = t; }
      throw new Error(msg || 'فشل حفظ الراتب');
    }
    const addData = await res.json().catch(() => ({}));
    const salaryId = addData.id;

    // بيانات الصرف قبل إغلاق المودال
    const empSel = document.getElementById('salaryEmployeeId');
    const empName = selEmp?.name || ((empSel && empSel.selectedOptions[0]) ? empSel.selectedOptions[0].textContent.trim() : 'الموظف');
    // الصافي المعتمد من السيرفر (بعد تقفيل قسط السلفة وترحيل الخصومات الزيادة)
    const net = (addData.net_salary != null) ? addData.net_salary : (data.net_salary || 0);
    if ((addData.deferred_deductions || 0) > 0) {
      showToast(`⚠️ ${addData.deferred_deductions} خصم معلّق مساحته مكفتش في الراتب — اترحّل للراتب الجاي`, 'warning');
    }
    // 🎯 مكافأة التارجت (بيحسبها السيرفر ويضيفها على الصافي تلقائياً)
    if ((addData.target_bonus || 0) > 0) {
      showToast(`🎯 حقق التارجت (${money(addData.target_achieved)} من ${money(addData.target_amount)}) — اتضافت مكافأة ${money(addData.target_bonus)} ج.م`, 'success', 5000);
    }
    closeSalaryModal();

    // 2) صرف فوري (خطوة واحدة): اختيار المحفظة ثم الصرف
    let paid = false;
    if (salaryId) {
      const result = await showPaySalaryModal(empName, net, data.month, data.year,
        addData.period_label ? { subtitle: 'أسبوع ' + addData.period_label } : undefined);
      if (result) {
        const payRes = await fetch(`elos-db://employee-salary-pay/${salaryId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ payment_method: result.method, wallet_type: result.walletType, wallet_id: result.walletId })
        });
        const pt = await payRes.text();
        let pd; try { pd = JSON.parse(pt); } catch { pd = { error: pt }; }
        if (!payRes.ok) throw new Error(pd.error || 'فشل في صرف الراتب');
        paid = true;
        // الخصومات والمكافآت بتتستهلك في السيرفر وقت الصرف (حسب حجزها للراتب)
        _pendingDeductionIds = [];
        _pendingBonusIds = [];
        showToast(`✅ تم صرف راتب ${empName} (${money(net)} ج.م)`, 'success');
      }
    }
    if (!paid) showToast('💾 تم حفظ الراتب (معلّق) — تقدر تصرفه من زر 💵', 'info');

    _pendingDeductionIds = [];
    _pendingBonusIds = [];
    await loadSalaries();
    await loadDeductions();
    await loadStats();
  } catch (error) {
    Logger.error('Error saving/paying salary:', error);
    showToast(error.message || 'حدث خطأ أثناء الصرف', 'error');
  }
}

async function paySalary(id) {
  // البحث عن بيانات الراتب
  const salary = salaries.find(s => s.id === id);
  if (!salary) return showToast('الراتب غير موجود', 'error');

  const empName = salary.employee_name || 'الموظف';
  const netSalary = salary.net_salary || 0;

  // عرض مودال اختيار طريقة الصرف
  const result = await showPaySalaryModal(empName, netSalary, salary.month, salary.year,
    isWeekSalaryRow(salary) ? { subtitle: salaryPeriodText(salary) } : undefined);
  if (!result) return;

  try {
    const res = await fetch(`elos-db://employee-salary-pay/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payment_method: result.method,
        wallet_type: result.walletType,
        wallet_id: result.walletId
      })
    });

    const responseText = await res.text();
    let data;
    try { data = JSON.parse(responseText); } catch { data = { error: responseText }; }
    if (!res.ok) throw new Error(data.error || 'فشل في صرف الراتب');

    showToast(`✅ تم صرف راتب ${empName} (${money(netSalary)} ج.م)`, 'success');
    await loadSalaries();
    await loadDeductions();
  } catch (error) {
    Logger.error('Error paying salary:', error);
    showToast(error.message || 'حدث خطأ', 'error');
  }
}

function showPaySalaryModal(empName, amount, month, year, opts) {
  opts = opts || {};
  const _icon = opts.icon || '💰';
  const _title = opts.title || `صرف راتب ${empName}`;
  const _subtitle = (opts.subtitle !== undefined) ? opts.subtitle : `${month}/${year}`;
  const _amountLabel = opts.amountLabel || 'صافي الراتب';
  const _confirmLabel = opts.confirmLabel || '💰 صرف الراتب';
  return new Promise(async (resolve) => {
    // إزالة أي مودال سابق
    document.getElementById('paySalaryOverlay')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'paySalaryOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);animation:fadeIn 0.2s ease;';

    // تحميل المحافظ (بيتفلتروا حسب طريقة الصرف المختارة)
    let payWallets = [];
    try {
      const mobileWallets = await fetch('elos-db://payment-wallets?type=mobile').then(r => r.json()).catch(() => []);
      const bankWallets = await fetch('elos-db://payment-wallets?type=bank').then(r => r.json()).catch(() => []);
      payWallets = [...mobileWallets, ...bankWallets].filter(w => w.is_active !== 0);
    } catch(e) {}
    // 🔧 القائمة بتعرض محافظ النوع المختار بس (كانت بتخلط الإلكتروني مع البنكي)
    const walletOptionsFor = (method) => {
      const matching = payWallets.filter(w => w.type === method);
      return matching.length
        ? matching.map(w => `<option value="${w.id}">${w.name}</option>`).join('')
        : '<option value="">لا توجد محافظ من هذا النوع</option>';
    };
    const walletsHtml = walletOptionsFor('mobile_wallet');

    overlay.innerHTML = `
      <div style="background:var(--card,#1e293b);border:1px solid var(--border,#334155);border-radius:16px;max-width:420px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,0.5);">
        <div style="padding:24px 24px 16px;text-align:center;">
          <div style="font-size:40px;margin-bottom:8px;">${_icon}</div>
          <h3 style="font-size:16px;font-weight:700;color:var(--text-primary,#f1f5f9);margin:0 0 4px;">${_title}</h3>
          <div style="font-size:13px;color:var(--text-secondary,#94a3b8);">${_subtitle}</div>
          <div style="margin:12px 0;padding:10px;background:rgba(16,185,129,0.1);border-radius:10px;border:1px solid rgba(16,185,129,0.2);">
            <div style="font-size:22px;font-weight:800;color:#10b981;">${money(amount)} ج.م</div>
            <div style="font-size:11px;color:var(--text-secondary,#94a3b8);margin-top:2px;">${_amountLabel}</div>
          </div>
        </div>
        <div style="padding:0 24px 16px;">
          <label style="font-size:13px;font-weight:600;color:var(--text-primary,#f1f5f9);display:block;margin-bottom:6px;">طريقة الصرف</label>
          <select id="paySalaryMethod" style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-family:inherit;">
            <option value="cash">💵 كاش من الخزينة</option>
            <option value="mobile_wallet">📱 محفظة إلكترونية</option>
            <option value="bank">🏦 تحويل بنكي</option>
          </select>
          <div id="paySalaryWalletGroup" style="display:none;margin-top:8px;">
            <select id="paySalaryWallet" style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-family:inherit;">
              ${walletsHtml || '<option value="">لا توجد محافظ</option>'}
            </select>
          </div>
        </div>
        <div style="padding:12px 24px 20px;display:flex;gap:10px;">
          <button id="paySalaryCancel" style="flex:1;padding:12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;">إلغاء</button>
          <button id="paySalaryConfirm" style="flex:1;padding:12px;border-radius:10px;border:none;background:linear-gradient(135deg,#10b981,#059669);color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;box-shadow:0 4px 12px rgba(16,185,129,0.3);">${_confirmLabel}</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    // تبديل طريقة الصرف: إظهار/إخفاء قائمة المحافظ + فلترتها حسب النوع المختار
    overlay.querySelector('#paySalaryMethod').onchange = function () {
      const group = document.getElementById('paySalaryWalletGroup');
      group.style.display = this.value === 'cash' ? 'none' : 'block';
      if (this.value !== 'cash') {
        document.getElementById('paySalaryWallet').innerHTML = walletOptionsFor(this.value);
      }
    };

    overlay.querySelector('#paySalaryConfirm').onclick = () => {
      const method = document.getElementById('paySalaryMethod').value;
      const walletEl = document.getElementById('paySalaryWallet');
      const walletId = method !== 'cash' && walletEl ? walletEl.value : null;
      if (method !== 'cash' && !walletId) {
        showToast('اختار المحفظة الأول — مفيش محفظة من النوع ده', 'error');
        return;
      }
      const walletType = method;
      overlay.remove();
      resolve({ method, walletType, walletId: walletId ? parseInt(walletId) : null });
    };
    overlay.querySelector('#paySalaryCancel').onclick = () => { overlay.remove(); resolve(null); };
    overlay.addEventListener('click', e => { if (e.target === overlay) { overlay.remove(); resolve(null); } });
  });
}

// ➖ مودال إضافة/إدارة خصومات الراتب (اسم + قيمة)
async function openDeductionsModal(salaryId) {
  const salary = salaries.find(s => s.id === salaryId);
  if (!salary) return showToast('الراتب غير موجود', 'error');
  if (salary.payment_status === 'paid' || salary.status === 'paid') {
    return showToast('لا يمكن تعديل خصومات راتب تم صرفه', 'error');
  }
  const emp = employees.find(e => e.id === salary.employee_id);
  const empName = emp?.name || salary.employee_name || 'الموظف';

  document.getElementById('deductionsOverlay')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'deductionsOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);animation:fadeIn 0.2s ease;';
  document.body.appendChild(overlay);

  async function render() {
    let list = [];
    try {
      const res = await fetch(`elos-db://employee-salary-deductions?salary_id=${salaryId}`);
      if (res.ok) { const d = await res.json(); list = d.deductions || []; }
    } catch (e) {}
    const total = list.reduce((s, r) => s + (r.amount || 0), 0);

    overlay.innerHTML = `
      <div style="background:var(--card,#1e293b);border:1px solid var(--border,#334155);border-radius:16px;max-width:460px;width:92%;box-shadow:0 20px 60px rgba(0,0,0,0.5);">
        <div style="padding:20px 24px 12px;text-align:center;">
          <div style="font-size:34px;margin-bottom:6px;">➖</div>
          <h3 style="font-size:16px;font-weight:700;color:var(--text-primary,#f1f5f9);margin:0 0 4px;">خصومات راتب ${empName}</h3>
          <div style="font-size:13px;color:var(--text-secondary,#94a3b8);">${salaryPeriodText(salary)}</div>
        </div>
        <div style="padding:0 24px;">
          <div style="max-height:200px;overflow:auto;border:1px solid var(--border,#334155);border-radius:10px;">
            ${list.length ? list.map(r => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border,#334155);">
                <span style="flex:1;color:var(--text-primary,#f1f5f9);font-size:13px;">${r.name}</span>
                <span style="color:var(--danger,#ef4444);font-weight:700;font-size:13px;">${money(r.amount)} ج.م</span>
                <button data-del="${r.id}" title="حذف الخصم" style="border:none;background:transparent;color:var(--danger,#ef4444);cursor:pointer;font-size:16px;padding:0 4px;">✕</button>
              </div>
            `).join('') : '<div style="padding:16px;text-align:center;color:var(--text-secondary,#94a3b8);font-size:13px;">لا توجد خصومات</div>'}
          </div>
          ${list.length ? `<div style="display:flex;justify-content:space-between;padding:10px 4px;font-weight:700;color:var(--text-primary,#f1f5f9);font-size:13px;"><span>إجمالي الخصومات المضافة</span><span style="color:var(--danger,#ef4444)">${money(total)} ج.م</span></div>` : ''}
        </div>
        <div style="padding:8px 24px 4px;">
          <label style="font-size:13px;font-weight:600;color:var(--text-primary,#f1f5f9);display:block;margin-bottom:6px;">إضافة خصم جديد</label>
          <div style="display:flex;gap:8px;">
            <input id="dedName" type="text" placeholder="اسم الخصم (مثال: تأخير)" style="flex:1;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-family:inherit;">
            <input id="dedAmount" type="number" step="0.01" min="0" placeholder="القيمة" style="width:110px;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-family:inherit;">
            <button id="dedAdd" style="padding:10px 16px;border-radius:10px;border:none;background:linear-gradient(135deg,#f59e0b,#d97706);color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;">إضافة</button>
          </div>
        </div>
        <div style="padding:14px 24px 20px;display:flex;gap:10px;">
          <button id="dedClose" style="flex:1;padding:12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;">تم</button>
        </div>
      </div>
    `;

    overlay.querySelector('#dedAdd').onclick = async () => {
      const name = document.getElementById('dedName').value.trim();
      const amount = parseFloat(document.getElementById('dedAmount').value) || 0;
      if (!name) return showToast('اكتب اسم الخصم', 'error');
      if (amount <= 0) return showToast('اكتب قيمة صحيحة', 'error');
      try {
        const res = await fetch('elos-db://employee-salary-deduction-add', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ salary_id: salaryId, name, amount })
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'فشل');
        showToast('✅ تم إضافة الخصم', 'success');
        salary.deductions = (salary.deductions || 0) + amount;
        salary.net_salary = (salary.net_salary || 0) - amount;
        await loadSalaries(); await loadStats();
        await render();
      } catch (e) { showToast(e.message || 'فشل في إضافة الخصم', 'error'); }
    };

    overlay.querySelectorAll('[data-del]').forEach(btn => {
      btn.onclick = async () => {
        const dedId = btn.getAttribute('data-del');
        try {
          const res = await fetch(`elos-db://employee-salary-deduction-delete/${dedId}`, { method: 'POST' });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'فشل');
          showToast('تم حذف الخصم', 'success');
          await loadSalaries(); await loadStats();
          await render();
        } catch (e) { showToast(e.message || 'فشل في حذف الخصم', 'error'); }
      };
    });

    overlay.querySelector('#dedClose').onclick = () => overlay.remove();
  }

  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  await render();
}

async function deleteSalary(id) {
  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm('هل أنت متأكد من حذف هذا الراتب؟', 'حذف', 'إلغاء', 'danger');
  if (!confirmed) return;

  try {
    const res = await fetch(`elos-db://employee-salary-delete/${id}`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());

    showToast('تم حذف الراتب', 'success');
    await loadSalaries();
    await loadStats();
  } catch (error) {
    Logger.error('Error deleting salary:', error);
    showToast('حدث خطأ أثناء الحذف', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 💳 ADVANCE MODAL
// ═══════════════════════════════════════════════════════════════
function openAdvanceModal() {
  document.getElementById('advanceModalTitle').textContent = 'إدّي سلفة';
  document.getElementById('advanceForm').reset();
  document.getElementById('advanceId').value = '';
  document.getElementById('advanceStartDate').value = new Date().toISOString().split('T')[0];
  updateAdvanceInstallmentLabel();
  document.getElementById('advanceModal').classList.add('active');
}

function closeAdvanceModal() {
  document.getElementById('advanceModal').classList.remove('active');
}

// 📅 القسط بيتخصم مرة من كل راتب — للموظف الأسبوعي يبقى قسط أسبوعي
function updateAdvanceInstallmentLabel() {
  const lbl = document.getElementById('advanceInstallmentLabel');
  if (!lbl) return;
  const emp = employees.find(e => String(e.id) === String(document.getElementById('advanceEmployeeId')?.value));
  lbl.textContent = isWeeklyEmp(emp) ? 'قيمة القسط الأسبوعي (من كل راتب أسبوع)' : 'قيمة القسط الشهري';
}
window.updateAdvanceInstallmentLabel = updateAdvanceInstallmentLabel;

function calculateInstallment() {
  const amount = parseFloat(document.getElementById('advanceAmount').value) || 0;
  const count = parseInt(document.getElementById('advanceInstallments').value) || 1;
  const installment = count > 0 ? amount / count : amount;
  document.getElementById('advanceInstallmentAmount').value = installment.toFixed(elosDp());
}

async function handleAdvanceSubmit(e) {
  e.preventDefault();

  // التقاط كل القيم قبل الإغلاق
  const amount = parseFloat(document.getElementById('advanceAmount').value) || 0;
  const count = parseInt(document.getElementById('advanceInstallments').value) || 1;
  const empSel = document.getElementById('advanceEmployeeId');
  const empId = parseInt(empSel.value);
  const empName = (empSel && empSel.selectedOptions[0]) ? empSel.selectedOptions[0].textContent.trim() : 'الموظف';
  const startDate = document.getElementById('advanceStartDate').value;
  const reason = document.getElementById('advanceReason').value;

  if (!empId) return showToast('اختر الموظف', 'error');
  if (amount <= 0) return showToast('أدخل مبلغ السلفة', 'error');

  closeAdvanceModal();

  // خطوة واحدة: نختار المحفظة اللي هتخرج منها السلفة فوراً (نفس منتقي صرف الراتب)
  const result = await showPaySalaryModal(empName, amount, '', '', {
    icon: '🤝', title: `سلفة لـ ${empName}`, subtitle: 'مقدم راتب — يُخصم من الرواتب الجاية',
    amountLabel: 'مبلغ السلفة', confirmLabel: '🤝 إدّي السلفة'
  });
  if (!result) { showToast('تم إلغاء صرف السلفة', 'info'); return; }

  const data = {
    employee_id: empId,
    amount: amount,
    installments_count: count,
    // تقريب لقرشين — بواقي القسمة بتتظبط في آخر قسط (السداد بيتقفل على المتبقي)
    installment_amount: elosRound((amount / count)),
    start_date: startDate,
    reason: reason,
    status: 'active', // صرف فوري — الكاش يخرج من الخزينة حالاً
    payment_method: result.method,
    wallet_type: result.walletType,
    wallet_id: result.walletId
  };

  try {
    let res = await fetch('elos-db://employee-advance-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error(await res.text());
    let result2 = await res.json();

    // 💵 كاب المسحوبات: الموظف خلّص راتب الشهر — الصرف محتاج تجاوز من admin
    if (result2 && result2.ok === false && result2.code === 'SALARY_EXHAUSTED') {
      const creds = await promptAdminAuth(
        `المتاح لـ ${empName} من راتب الشهر: ${money(result2.available || 0)} ج.م فقط`,
        `المطلوب صرفه ${money(amount)} ج.م — أدخل بيانات المدير للتجاوز`
      );
      if (!creds) { showToast('تم إلغاء صرف السلفة — الموظف استنفد راتب الشهر', 'warning'); return; }
      res = await fetch('elos-db://employee-advance-add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, admin_override: true, admin_username: creds.username, admin_password: creds.password })
      });
      if (!res.ok) throw new Error(await res.text());
      result2 = await res.json();
      if (result2 && result2.ok === false) {
        showToast(result2.error || 'بيانات المدير غير صحيحة — الصرف مرفوض', 'error');
        return;
      }
    } else if (result2 && result2.ok === false) {
      showToast(result2.error || 'حدث خطأ أثناء صرف السلفة', 'error');
      return;
    }

    showToast(`🤝 اتصرفت سلفة ${money(amount)} ج.م لـ ${empName} (خرجت من الخزينة)`, 'success');
    await loadAdvances();
    await loadStats();
  } catch (error) {
    Logger.error('Error giving advance:', error);
    showToast(error.message || 'حدث خطأ أثناء صرف السلفة', 'error');
  }
}

// 🔐 مودال بيانات المدير (لتجاوز كاب المسحوبات) — بيرجع {username, password} أو null.
// التحقق الفعلي بيتم سيرفر-سايد مع طلب الصرف نفسه — المودال بيجمع البيانات بس.
function promptAdminAuth(title, subtitle) {
  return new Promise((resolve) => {
    document.getElementById('adminAuthOverlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'adminAuthOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);';
    const inpStyle = 'width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-family:inherit;';
    overlay.innerHTML = `
      <div style="background:var(--card,#1e293b);border:1px solid var(--border,#334155);border-radius:16px;max-width:400px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,0.5);">
        <div style="padding:20px 24px 8px;text-align:center;">
          <div style="font-size:36px;margin-bottom:6px;">🔐</div>
          <h3 style="font-size:15px;font-weight:700;color:var(--text-primary,#f1f5f9);margin:0;">${escapeHtml(title || 'تصريح المدير مطلوب')}</h3>
          <p style="font-size:12px;color:var(--text-secondary,#94a3b8);margin:6px 0 0;">${escapeHtml(subtitle || '')}</p>
        </div>
        <div style="padding:8px 24px;display:grid;gap:10px;">
          <input id="capAdminUser" placeholder="اسم مستخدم المدير" style="${inpStyle}" autocomplete="off">
          <input id="capAdminPass" type="password" placeholder="كلمة المرور" style="${inpStyle}" autocomplete="off">
        </div>
        <div style="padding:14px 24px 20px;display:flex;gap:10px;">
          <button id="capAdminCancel" style="flex:1;padding:12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;">إلغاء</button>
          <button id="capAdminOk" style="flex:1;padding:12px;border-radius:10px;border:none;background:linear-gradient(135deg,#f59e0b,#d97706);color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;">🔓 تجاوز الحد</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const done = (val) => { overlay.remove(); resolve(val); };
    overlay.addEventListener('click', e => { if (e.target === overlay) done(null); });
    overlay.querySelector('#capAdminCancel').onclick = () => done(null);
    overlay.querySelector('#capAdminOk').onclick = () => {
      const username = document.getElementById('capAdminUser').value.trim();
      const password = document.getElementById('capAdminPass').value;
      if (!username || !password) { showToast('أدخل اسم المستخدم وكلمة المرور', 'error'); return; }
      done({ username, password });
    };
    overlay.querySelector('#capAdminPass').addEventListener('keydown', e => { if (e.key === 'Enter') overlay.querySelector('#capAdminOk').click(); });
    setTimeout(() => document.getElementById('capAdminUser')?.focus(), 50);
  });
}

async function approveAdvance(id) {
  try {
    const res = await fetch(`elos-db://employee-advance-approve/${id}`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());

    showToast('تمت الموافقة على السلفة', 'success');
    await loadAdvances();
    await loadStats();
  } catch (error) {
    Logger.error('Error approving advance:', error);
    showToast('حدث خطأ', 'error');
  }
}

async function rejectAdvance(id) {
  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm('هل تريد رفض هذه السلفة؟', 'رفض', 'إلغاء', 'warning');
  if (!confirmed) return;

  try {
    const res = await fetch(`elos-db://employee-advance-reject/${id}`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());

    showToast('تم رفض السلفة', 'success');
    await loadAdvances();
    await loadStats();
  } catch (error) {
    Logger.error('Error rejecting advance:', error);
    showToast('حدث خطأ', 'error');
  }
}

async function payAdvanceInstallment(id) {
  const advance = advances.find(a => a.id === id);
  if (!advance) return;

  const installmentAmount = advance.installment_amount || 0;
  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm(`هل تريد سداد قسط بقيمة ${money(installmentAmount)} ج.م؟`, 'سداد', 'إلغاء', 'warning');
  if (!confirmed) return;

  try {
    const res = await fetch(`elos-db://employee-advance-pay/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: installmentAmount })
    });

    if (!res.ok) throw new Error(await res.text());

    showToast('تم سداد القسط بنجاح', 'success');
    await loadAdvances();
  } catch (error) {
    Logger.error('Error paying installment:', error);
    showToast('حدث خطأ', 'error');
  }
}

async function deleteAdvance(id) {
  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm('حذف السلفة هيرجّع مبلغها للخزينة. متأكد؟', 'حذف', 'إلغاء', 'danger');
  if (!confirmed) return;

  try {
    const res = await fetch(`elos-db://employee-advance-delete/${id}`, { method: 'POST' });
    const t = await res.text();
    let d; try { d = JSON.parse(t); } catch { d = { error: t }; }
    if (!res.ok) throw new Error(d.error || 'فشل حذف السلفة');

    showToast('🗑️ تم حذف السلفة ورجوع مبلغها للخزينة', 'success');
    await loadAdvances();
    await loadStats();
  } catch (error) {
    Logger.error('Error deleting advance:', error);
    showToast(error.message || 'حدث خطأ أثناء الحذف', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🏖️ VACATION MODAL
// ═══════════════════════════════════════════════════════════════
function openVacationModal() {
  document.getElementById('vacationModalTitle').textContent = 'طلب إجازة جديدة';
  document.getElementById('vacationForm').reset();
  document.getElementById('vacationId').value = '';
  document.getElementById('vacationBalance').value = '--';
  document.getElementById('vacationModal').classList.add('active');
}

function closeVacationModal() {
  document.getElementById('vacationModal').classList.remove('active');
}

function showVacationBalance() {
  const empId = document.getElementById('vacationEmployeeId').value;
  if (!empId) {
    document.getElementById('vacationBalance').value = '--';
    return;
  }

  const emp = employees.find(e => e.id == empId);
  document.getElementById('vacationBalance').value = (emp?.vacation_balance || 0) + ' يوم';
}

function calculateVacationDays() {
  const from = document.getElementById('vacationFromDate').value;
  const to = document.getElementById('vacationToDate').value;

  if (!from || !to) {
    document.getElementById('vacationDays').value = 0;
    return;
  }

  const fromDate = new Date(from);
  const toDate = new Date(to);
  const diffTime = Math.abs(toDate - fromDate);
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;

  document.getElementById('vacationDays').value = diffDays;
}

async function handleVacationSubmit(e) {
  e.preventDefault();

  const data = {
    employee_id: parseInt(document.getElementById('vacationEmployeeId').value),
    vacation_type: document.getElementById('vacationType').value,
    from_date: document.getElementById('vacationFromDate').value,
    to_date: document.getElementById('vacationToDate').value,
    days_count: parseInt(document.getElementById('vacationDays').value) || 0,
    reason: document.getElementById('vacationReason').value,
    status: 'pending'
  };

  try {
    const res = await fetch('elos-db://employee-vacation-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });

    if (!res.ok) throw new Error(await res.text());

    showToast('تم تقديم طلب الإجازة', 'success');
    closeVacationModal();
    await loadVacations();
    await loadStats();
  } catch (error) {
    Logger.error('Error saving vacation:', error);
    showToast('حدث خطأ أثناء الحفظ', 'error');
  }
}

async function approveVacation(id) {
  try {
    const res = await fetch(`elos-db://employee-vacation-approve/${id}`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());

    showToast('تمت الموافقة على الإجازة', 'success');
    await loadVacations();
    await loadEmployees(); // Refresh vacation balance
    await loadStats();
  } catch (error) {
    Logger.error('Error approving vacation:', error);
    showToast('حدث خطأ', 'error');
  }
}

async function rejectVacation(id) {
  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm('هل تريد رفض هذه الإجازة؟', 'رفض', 'إلغاء', 'warning');
  if (!confirmed) return;

  try {
    const res = await fetch(`elos-db://employee-vacation-reject/${id}`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());

    showToast('تم رفض الإجازة', 'success');
    await loadVacations();
    await loadStats();
  } catch (error) {
    Logger.error('Error rejecting vacation:', error);
    showToast('حدث خطأ', 'error');
  }
}

async function deleteVacation(id) {
  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm('هل أنت متأكد من حذف هذه الإجازة؟', 'حذف', 'إلغاء', 'danger');
  if (!confirmed) return;

  try {
    const res = await fetch(`elos-db://employee-vacation-delete/${id}`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());

    showToast('تم حذف الإجازة', 'success');
    await loadVacations();
    await loadStats();
  } catch (error) {
    Logger.error('Error deleting vacation:', error);
    showToast('حدث خطأ أثناء الحذف', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📋 ATTENDANCE MODAL
// ═══════════════════════════════════════════════════════════════
function openAttendanceModal() {
  document.getElementById('attendanceForm').reset();
  document.getElementById('attendanceId').value = '';
  document.getElementById('attendanceDate').value = new Date().toISOString().split('T')[0];

  // إعادة تعيين الفترات
  const container = document.getElementById('attendanceSessionsContainer');
  container.innerHTML = `
    <div class="session-row" style="display:flex;gap:8px;margin-bottom:8px;align-items:flex-end">
      <div style="flex:1">
        <label class="form-label" style="font-size:11px">وقت الحضور</label>
        <input type="time" class="form-input session-checkin" style="font-size:12px">
      </div>
      <div style="flex:1">
        <label class="form-label" style="font-size:11px">وقت الانصراف</label>
        <input type="time" class="form-input session-checkout" style="font-size:12px">
      </div>
      <button type="button" class="btn btn-sm btn-danger" onclick="removeSession(this)" style="height:38px">🗑️</button>
    </div>
  `;

  document.getElementById('attendanceModal').classList.add('active');
}

function addSession() {
  const container = document.getElementById('attendanceSessionsContainer');
  const sessionRow = document.createElement('div');
  sessionRow.className = 'session-row';
  sessionRow.style.cssText = 'display:flex;gap:8px;margin-bottom:8px;align-items:flex-end';
  sessionRow.innerHTML = `
    <div style="flex:1">
      <label class="form-label" style="font-size:11px">وقت الحضور</label>
      <input type="time" class="form-input session-checkin" style="font-size:12px">
    </div>
    <div style="flex:1">
      <label class="form-label" style="font-size:11px">وقت الانصراف</label>
      <input type="time" class="form-input session-checkout" style="font-size:12px">
    </div>
    <button type="button" class="btn btn-sm btn-danger" onclick="removeSession(this)" style="height:38px">🗑️</button>
  `;
  container.appendChild(sessionRow);
}

function removeSession(btn) {
  const container = document.getElementById('attendanceSessionsContainer');
  const sessions = container.querySelectorAll('.session-row');
  if (sessions.length > 1) {
    btn.closest('.session-row').remove();
  } else {
    showToast('يجب وجود فترة واحدة على الأقل', 'warning');
  }
}

function toggleSalaryFields() {
  const salaryType = document.getElementById('employeeSalaryType').value;
  // 📅 عناوين الراتب والبدل بتتبع الدورة (شهري/أسبوعي)
  const pcEl = document.getElementById('employeePayCycle');
  const weekly = pcEl?.value === 'weekly';
  const salLabel = document.getElementById('employeeSalaryLabel');
  if (salLabel) salLabel.textContent = weekly ? 'الراتب الأسبوعي' : 'الراتب الشهري';
  const allowLabel = document.getElementById('employeeAllowancesLabel');
  if (allowLabel) allowLabel.textContent = weekly ? 'البدلات الثابتة (أسبوعياً)' : 'البدلات الثابتة (شهرياً)';
  const pcHint = document.getElementById('employeePayCycleHint');
  if (pcHint) {
    const changed = pcEl && pcEl.dataset.initial && pcEl.dataset.initial !== pcEl.value && document.getElementById('employeeId')?.value;
    const parts = [];
    if (weekly) parts.push(salaryType === 'hourly'
      ? 'بيتحسب كل أسبوع بساعات الأسبوع × سعر الساعة.'
      : 'الراتب اللي هتكتبه هو راتب الأسبوع، وبيتحسب كل أسبوع لوحده. التارجت الشهري بيتضاف في أسبوع آخر الشهر.');
    if (changed) parts.push('⚠️ غيّرت الدورة: لو فيه راتب متحسب للشهر الحالي، شاشة الراتب هتنبهك قبل ما تدفع نفس الأيام مرتين.');
    pcHint.textContent = parts.join(' ');
    pcHint.style.display = parts.length ? '' : 'none';
  }
  const monthlyGroup = document.getElementById('monthlySalaryGroup');
  const hourlyGroup = document.getElementById('hourlyRateGroup');
  const salaryInput = document.getElementById('employeeSalary');
  const hourlyInput = document.getElementById('employeeHourlyRate');

  if (salaryType === 'hourly') {
    monthlyGroup.style.display = 'none';
    hourlyGroup.style.display = 'block';
    salaryInput.removeAttribute('required');
    hourlyInput.setAttribute('required', 'required');
  } else {
    monthlyGroup.style.display = 'block';
    hourlyGroup.style.display = 'none';
    salaryInput.setAttribute('required', 'required');
    hourlyInput.removeAttribute('required');
  }
}

function closeAttendanceModal() {
  document.getElementById('attendanceModal').classList.remove('active');
}

async function handleAttendanceSubmit(e) {
  e.preventDefault();

  // جمع الفترات
  const sessionRows = document.querySelectorAll('#attendanceSessionsContainer .session-row');
  const sessions = [];

  sessionRows.forEach(row => {
    const checkIn = row.querySelector('.session-checkin').value;
    const checkOut = row.querySelector('.session-checkout').value;

    if (checkIn) {
      sessions.push({
        check_in: checkIn,
        check_out: checkOut || null,
        notes: ''
      });
    }
  });

  // إذا لم تكن هناك فترات، استخدام الحقول القديمة
  let checkIn = null;
  let checkOut = null;

  if (sessions.length === 0) {
    checkIn = document.getElementById('attendanceCheckIn')?.value || null;
    checkOut = document.getElementById('attendanceCheckOut')?.value || null;
  } else if (sessions.length === 1) {
    // إذا كانت فترة واحدة، استخدامها كقيم رئيسية
    checkIn = sessions[0].check_in;
    checkOut = sessions[0].check_out;
  } else {
    // عدة فترات، استخدام أول فترة كقيم رئيسية
    checkIn = sessions[0].check_in;
    checkOut = sessions[sessions.length - 1].check_out || null;
  }

  const data = {
    employee_id: parseInt(document.getElementById('attendanceEmployeeId').value),
    date: document.getElementById('attendanceDate').value,
    attendance_date: document.getElementById('attendanceDate').value,
    check_in: checkIn,
    check_out: checkOut,
    status: document.getElementById('attendanceStatus').value,
    notes: document.getElementById('attendanceNotes').value,
    sessions: sessions.length > 0 ? sessions : undefined
  };

  try {
    const res = await fetch('elos-db://employee-attendance-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });

    if (!res.ok) throw new Error(await res.text());

    showToast('تم تسجيل الحضور', 'success');
    closeAttendanceModal();
    await loadAttendance();
    await loadStats();
  } catch (error) {
    Logger.error('Error saving attendance:', error);
    showToast('حدث خطأ أثناء الحفظ', 'error');
  }
}

async function deleteAttendance(id) {
  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm('هل أنت متأكد من حذف هذا السجل؟', 'حذف', 'إلغاء', 'danger');
  if (!confirmed) return;

  try {
    const res = await fetch(`elos-db://employee-attendance-delete/${id}`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());

    showToast('تم حذف السجل', 'success');
    await loadAttendance();
    await loadStats();
  } catch (error) {
    Logger.error('Error deleting attendance:', error);
    showToast('حدث خطأ أثناء الحذف', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📊 REPORTS
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// 📄 كشف راتب موظف — مودال اختيار (موظف محدد أو الكل) قبل التقرير
// ═══════════════════════════════════════════════════════════════
function generatePayslipReport() {
  if (!salaries || salaries.length === 0) {
    showToast('لا توجد رواتب مسجّلة بعد', 'warning');
    return;
  }

  // الموظفين اللي ليهم رواتب فعلاً (مش كل الموظفين — عشان مايختارش حد مالوش كشف)
  const empIdsWithSalaries = [...new Set(salaries.map(s => s.employee_id))];
  const sel = document.getElementById('payslipEmployeeId');
  if (sel) {
    sel.innerHTML = '<option value="all">👥 كل الموظفين — تقرير واحد مجمّع</option>'
      + empIdsWithSalaries.map(id => {
          const e = employees.find(x => x.id === id);
          const count = salaries.filter(s => s.employee_id === id).length;
          return `<option value="${id}">${escapeHtml(e?.name || 'موظف #' + id)} (${count} كشف)</option>`;
        }).join('');
  }

  // السنين الموجودة فعلاً في البيانات
  const yearSel = document.getElementById('payslipYear');
  if (yearSel) {
    const years = [...new Set(salaries.map(s => String(s.year)))].sort((a, b) => b - a);
    yearSel.innerHTML = '<option value="">كل السنوات</option>'
      + years.map(y => `<option value="${y}">${y}</option>`).join('');
  }

  const monthSel = document.getElementById('payslipMonth');
  if (monthSel) monthSel.value = '';

  updatePayslipHint();
  document.getElementById('payslipReportModal')?.classList.add('active');
}

function closePayslipReportModal() {
  document.getElementById('payslipReportModal')?.classList.remove('active');
}

function updatePayslipHint() {
  const hint = document.getElementById('payslipHint');
  if (!hint) return;
  const v = document.getElementById('payslipEmployeeId')?.value;
  hint.textContent = v === 'all'
    ? 'هيطلع تقرير واحد فيه كل الموظفين في جدول مجمّع مع الإجماليات.'
    : 'هيطلع كشف راتب تفصيلي للموظف ده — كل شهر في كشف مستقل بالاستحقاقات والاستقطاعات.';
}

function runPayslipReport() {
  const empId = document.getElementById('payslipEmployeeId')?.value || 'all';
  const month = document.getElementById('payslipMonth')?.value || '';
  const year = document.getElementById('payslipYear')?.value || '';

  let filtered = [...salaries];
  if (empId !== 'all') filtered = filtered.filter(s => String(s.employee_id) === String(empId));
  if (month) filtered = filtered.filter(s => s.month === month);
  if (year) filtered = filtered.filter(s => String(s.year) === String(year));

  if (!filtered.length) {
    showToast('لا توجد بيانات مطابقة للاختيار', 'error');
    return;
  }

  closePayslipReportModal();

  if (empId === 'all') {
    printCombinedPayslips(filtered);
  } else {
    printSingleEmployeePayslips(filtered, employees.find(e => String(e.id) === String(empId)));
  }
}

// التقرير المجمّع (كل الموظفين في جدول واحد) — السلوك الأصلي
function printCombinedPayslips(filtered) {

  const rows = filtered.map((s, idx) => {
    const emp = employees.find(e => e.id === s.employee_id);
    const isHourly = emp?.salary_type === 'hourly';
    const salaryTypeLabel = isHourly ? `<br><small style="color:#666">(بالساعة)</small>` : '';
    return `
      <tr>
        <td>${idx + 1}</td>
        <td>${emp?.name || 'غير معروف'}</td>
        <td>${salaryPeriodText(s)}</td>
        <td>${money(s.base_salary || 0)}${salaryTypeLabel}</td>
        <td>${money(s.allowances || 0)}</td>
        <td>${money(s.bonus || 0)}</td>
        <td style="color:green;font-weight:${(s.repair_commission || 0) > 0 ? 'bold' : 'normal'}">${money(s.repair_commission || 0)}</td>
        <td style="color:green;font-weight:${(s.sales_commission || 0) > 0 ? 'bold' : 'normal'}">${money(s.sales_commission || 0)}</td>
        <td style="color:#7b1fa2;font-weight:${(s.target_bonus || 0) > 0 ? 'bold' : 'normal'}">${money(s.target_bonus || 0)}</td>
        <td>${money(s.deductions || 0)}</td>
        <td>${money(s.advance_deduction || 0)}</td>
        <td><strong>${money(s.net_salary || 0)}</strong></td>
        <td>${getSalaryStatus(s.status)}</td>
      </tr>
    `;
  }).join('');

  const totalNet = filtered.reduce((sum, s) => sum + (s.net_salary || 0), 0);
  const totalRepairComm = filtered.reduce((sum, s) => sum + (s.repair_commission || 0), 0);
  const totalSalesComm = filtered.reduce((sum, s) => sum + (s.sales_commission || 0), 0);
  const totalTargetBonus = filtered.reduce((sum, s) => sum + (s.target_bonus || 0), 0);

  const printWindow = window.open('', '_blank');
  printWindow.document.write(`
    <!DOCTYPE html>
    <html dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>كشف الرواتب</title>
      <style>
        body { font-family: 'Cairo', 'Segoe UI', sans-serif; padding: 20px; background: white; color: #333; }
        h1 { text-align: center; margin-bottom: 20px; }
        table { width: 100%; border-collapse: collapse; margin: 20px 0; }
        th, td { border: 1px solid #ddd; padding: 10px; text-align: center; }
        th { background: #f5f5f5; font-weight: bold; }
        .total-row { background: #e8f5e9; font-weight: bold; }
        .print-btn { position: fixed; top: 16px; left: 16px; padding: 12px 28px; border: none; border-radius: 10px;
                     background: linear-gradient(135deg, #10b981, #059669); color: #fff; font-size: 15px; font-weight: 700;
                     cursor: pointer; font-family: inherit; box-shadow: 0 4px 14px rgba(16,185,129,0.35); }
        .print-btn:hover { filter: brightness(1.08); }
        @media print { body { padding: 0; } .print-btn { display: none; } }
      </style>
    </head>
    <body>
      <button class="print-btn" onclick="window.print()">🖨️ طباعة</button>
      <h1>📊 كشف الرواتب</h1>
      <p style="text-align:center">تاريخ الطباعة: ${new Date().toLocaleDateString('ar-EG-u-nu-latn')}</p>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>الموظف</th>
            <th>الفترة</th>
            <th>الراتب الأساسي</th>
            <th>البدلات</th>
            <th>المكافآت</th>
            <th>عمولة الصيانة</th>
            <th>عمولة المبيعات</th>
            <th>🎯 مكافأة التارجت</th>
            <th>الخصومات</th>
            <th>خصم السلف</th>
            <th>صافي الراتب</th>
            <th>الحالة</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
          <tr class="total-row">
            <td colspan="6">الإجمالي</td>
            <td style="color:green">${money(totalRepairComm)}</td>
            <td style="color:green">${money(totalSalesComm)}</td>
            <td style="color:#7b1fa2">${money(totalTargetBonus)}</td>
            <td colspan="2"></td>
            <td>${money(totalNet)}</td>
            <td></td>
          </tr>
        </tbody>
      </table>    </body>
    </html>
  `);
  printWindow.document.close();
}

// ═══════════════════════════════════════════════════════════════
// 📄 كشف راتب تفصيلي لموظف واحد — كل شهر في كشف مستقل (صفحة لكل كشف)
// ═══════════════════════════════════════════════════════════════
function printSingleEmployeePayslips(records, emp) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyName = settings.companyName || ElosBrand.fallback();
  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';
  const esc = window.escapeHtml || (s => String(s == null ? '' : s));
  const payslipMoney = (n) => money(n || 0) + ' ج.م';

  const jobTitle = emp?.job_title || '';
  // 📅 الدورة (شهري/أسبوعي) جنب النوع — «شهري» للثابت الشهري زي ما كان
  const salaryTypeLabel = emp?.salary_type === 'hourly' ? ('بالساعة' + (isWeeklyEmp(emp) ? ' — أسبوعي' : ''))
    : emp?.salary_type === 'daily' ? 'يومي' : payCycleLabel(emp);

  // ترتيب من الأحدث للأقدم
  //    (أسابيع نفس الشهر بالأحدث — period_start)
  const sorted = [...records].sort((a, b) =>
    (String(b.year) + b.month).localeCompare(String(a.year) + a.month)
    || String(b.period_start || '').localeCompare(String(a.period_start || '')));

  const slips = sorted.map((s, i) => {
    const earnings = [
      ['الراتب الأساسي', s.base_salary],
      ['البدلات', s.allowances],
      ['المكافآت', s.bonus],
      ['عمولة الصيانة', s.repair_commission],
      ['عمولة المبيعات', s.sales_commission],
      ['🎯 مكافأة التارجت', s.target_bonus]
    ].filter(([, v]) => Number(v || 0) !== 0);

    const deductions = [
      ['الخصومات', s.deductions],
      ['خصم السلف', s.advance_deduction]
    ].filter(([, v]) => Number(v || 0) !== 0);

    const totalEarnings = earnings.reduce((t, [, v]) => t + Number(v || 0), 0);
    const totalDeductions = deductions.reduce((t, [, v]) => t + Number(v || 0), 0);

    const row = (label, val, color) =>
      `<div class="row"><span>${label}</span><b${color ? ` style="color:${color}"` : ''}>${payslipMoney(val)}</b></div>`;

    return `
    <div class="slip"${i > 0 ? ' style="page-break-before:always"' : ''}>
      <div class="slip-head">
        <div>
          <div class="co">${esc(companyName)}</div>
          ${companyPhone || companyAddress ? `<div class="co-sub">${esc([companyPhone, companyAddress].filter(Boolean).join(' • '))}</div>` : ''}
        </div>
        <div class="doc">
          <div class="doc-t">كشف راتب</div>
          <div class="doc-p">${salaryPeriodText(s, ' ')}</div>
        </div>
      </div>

      <div class="emp">
        <div><span>الموظف</span><b>${esc(emp?.name || 'غير معروف')}</b></div>
        ${jobTitle ? `<div><span>الوظيفة</span><b>${esc(jobTitle)}</b></div>` : ''}
        <div><span>نوع الراتب</span><b>${salaryTypeLabel}</b></div>
        <div><span>الحالة</span><b>${getSalaryStatus(s.status)}</b></div>
      </div>

      <div class="cols">
        <div class="box">
          <div class="box-t green">الاستحقاقات</div>
          ${earnings.length ? earnings.map(([l, v]) => row(l, v)).join('') : '<div class="row"><span>—</span><b>0.00 ج.م</b></div>'}
          <div class="row total"><span>إجمالي الاستحقاقات</span><b>${payslipMoney(totalEarnings)}</b></div>
        </div>
        <div class="box">
          <div class="box-t red">الاستقطاعات</div>
          ${deductions.length ? deductions.map(([l, v]) => row(l, v, '#dc2626')).join('') : '<div class="row"><span>لا يوجد</span><b>0.00 ج.م</b></div>'}
          <div class="row total"><span>إجمالي الاستقطاعات</span><b style="color:#dc2626">${payslipMoney(totalDeductions)}</b></div>
        </div>
      </div>

      <div class="net">
        <span>صافي الراتب المستحق</span>
        <b>${payslipMoney(s.net_salary)}</b>
      </div>

      ${s.notes ? `<div class="notes"><b>ملاحظات:</b> ${esc(s.notes)}</div>` : ''}

      <div class="sign">
        <div><div class="line">توقيع الموظف</div></div>
        <div><div class="line">توقيع المسؤول</div></div>
      </div>
    </div>`;
  }).join('');

  const grandNet = sorted.reduce((t, s) => t + Number(s.net_salary || 0), 0);
  const summary = sorted.length > 1 ? `
    <div class="slip" style="page-break-before:always">
      <div class="slip-head"><div><div class="co">${esc(companyName)}</div></div>
        <div class="doc"><div class="doc-t">ملخص</div><div class="doc-p">${esc(emp?.name || '')}</div></div></div>
      <table class="sum">
        <thead><tr><th>#</th><th>الفترة</th><th>الاستحقاق</th><th>الاستقطاع</th><th>الصافي</th><th>الحالة</th></tr></thead>
        <tbody>
          ${sorted.map((s, i) => {
            const e = Number(s.base_salary || 0) + Number(s.allowances || 0) + Number(s.bonus || 0)
              + Number(s.repair_commission || 0) + Number(s.sales_commission || 0) + Number(s.target_bonus || 0);
            const d = Number(s.deductions || 0) + Number(s.advance_deduction || 0);
            return `<tr><td>${i + 1}</td><td>${salaryPeriodText(s, ' ')}</td>
              <td>${payslipMoney(e)}</td><td>${payslipMoney(d)}</td>
              <td><strong>${payslipMoney(s.net_salary || 0)}</strong></td><td>${getSalaryStatus(s.status)}</td></tr>`;
          }).join('')}
          <tr class="sum-total"><td colspan="4">الإجمالي (${sorted.length} كشف)</td>
            <td colspan="2"><strong>${payslipMoney(grandNet)}</strong></td></tr>
        </tbody>
      </table>
    </div>` : '';

  const w = window.open('', '_blank');
  if (!w) { showToast('يرجى السماح بالنوافذ المنبثقة', 'warning'); return; }
  w.document.write(`<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8">
  <title>كشف راتب — ${esc(emp?.name || '')}</title>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Cairo','Segoe UI',Tahoma,sans-serif;background:#eef2f7;padding:70px 18px 18px;color:#1e293b}
    .slip{background:#fff;max-width:820px;margin:0 auto 18px;padding:26px 30px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08)}
    .slip-head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #2563eb;padding-bottom:12px;margin-bottom:16px}
    .co{font-size:21px;font-weight:800;color:#0f172a}
    .co-sub{font-size:11px;color:#64748b;margin-top:3px}
    .doc{text-align:left}
    .doc-t{font-size:18px;font-weight:800;color:#2563eb}
    .doc-p{font-size:13px;color:#475569;margin-top:2px;font-weight:600}
    .emp{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin-bottom:16px}
    .emp div span{display:block;font-size:10.5px;color:#64748b;font-weight:600}
    .emp div b{font-size:13px;color:#0f172a}
    .cols{display:grid;grid-template-columns:1fr 1fr;gap:14px}
    .box{border:1px solid #e2e8f0;border-radius:10px;overflow:hidden}
    .box-t{padding:8px 13px;font-size:12.5px;font-weight:800;color:#fff}
    .box-t.green{background:#16a34a}
    .box-t.red{background:#dc2626}
    .row{display:flex;justify-content:space-between;padding:8px 13px;font-size:12.5px;border-bottom:1px solid #f1f5f9}
    .row b{font-weight:700}
    .row.total{background:#f8fafc;font-weight:800;border-bottom:none}
    .net{margin-top:16px;background:#2563eb;color:#fff;border-radius:10px;padding:14px 18px;display:flex;justify-content:space-between;align-items:center}
    .net span{font-size:13px;font-weight:600;opacity:.92}
    .net b{font-size:22px;font-weight:800}
    .notes{margin-top:12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:9px 13px;font-size:12px;color:#92400e}
    .sign{display:flex;gap:50px;margin-top:34px}
    .sign>div{flex:1;text-align:center;font-size:11.5px;color:#475569;font-weight:700}
    .sign .line{border-top:1px solid #94a3b8;margin-top:34px;padding-top:6px}
    table.sum{width:100%;border-collapse:collapse;margin-top:6px}
    table.sum th{background:#1e293b;color:#fff;font-size:12px;padding:9px}
    table.sum td{border-bottom:1px solid #e2e8f0;padding:9px;text-align:center;font-size:12.5px}
    .sum-total{background:#e8f5e9;font-weight:800}
    .print-btn{position:fixed;top:16px;left:16px;padding:12px 28px;border:none;border-radius:10px;background:linear-gradient(135deg,#10b981,#059669);color:#fff;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;box-shadow:0 4px 14px rgba(16,185,129,.35);z-index:99}
    @media print{body{background:#fff;padding:0}.slip{box-shadow:none;margin:0;border-radius:0;max-width:none}.print-btn{display:none}}
  </style></head><body>
  <button class="print-btn" onclick="window.print()">🖨️ طباعة</button>
  ${slips}${summary}
  </body></html>`);
  w.document.close();
}

function generateMonthlySalaryReport() {
  const now = new Date();
  const currentMonth = String(now.getMonth() + 1).padStart(2, '0');
  const currentYear = now.getFullYear();

  // ✅ السنة في القاعدة رقم — المقارنة الصارمة مع نص كانت بتخلي التقرير فاضي دايماً
  const monthlySalaries = salaries.filter(s => s.month === currentMonth && Number(s.year) === currentYear);

  if (!monthlySalaries.length) {
    showToast('لا توجد رواتب لهذا الشهر', 'error');
    return;
  }

  const totalBase = monthlySalaries.reduce((sum, s) => sum + (s.base_salary || 0), 0);
  const totalAllowances = monthlySalaries.reduce((sum, s) => sum + (s.allowances || 0), 0);
  const totalBonus = monthlySalaries.reduce((sum, s) => sum + (s.bonus || 0), 0);
  const totalCommission = monthlySalaries.reduce((sum, s) => sum + (s.repair_commission || 0), 0);
  const totalSalesComm = monthlySalaries.reduce((sum, s) => sum + (s.sales_commission || 0), 0);
  const totalTargetBonus = monthlySalaries.reduce((sum, s) => sum + (s.target_bonus || 0), 0);
  const totalIncentives = totalCommission + totalSalesComm + totalTargetBonus;
  const totalDeductions = monthlySalaries.reduce((sum, s) => sum + (s.deductions || 0), 0);
  const totalAdvanceDeduction = monthlySalaries.reduce((sum, s) => sum + (s.advance_deduction || 0), 0);
  const totalNet = monthlySalaries.reduce((sum, s) => sum + (s.net_salary || 0), 0);
  const paidCount = monthlySalaries.filter(s => s.status === 'paid').length;
  const pendingCount = monthlySalaries.filter(s => s.status === 'pending').length;

  const rows = monthlySalaries.map((s, idx) => {
    const emp = employees.find(e => e.id === s.employee_id);
    const isHourly = emp?.salary_type === 'hourly';
    const salaryTypeLabel = isHourly ? `<br><small style="color:#666;font-size:10px">(بالساعة)</small>` : '';
    return `
      <tr>
        <td>${idx + 1}</td>
        <td>${emp?.name || 'غير معروف'}${isWeekSalaryRow(s) ? `<br><small style="color:#666;font-size:10px">(${salaryPeriodText(s)})</small>` : ''}</td>
        <td>${emp?.department || '-'}</td>
        <td>${money(s.base_salary || 0)}${salaryTypeLabel}</td>
        <td>${money(s.allowances || 0)}</td>
        <td>${money(s.bonus || 0)}</td>
        <td style="color:green;font-weight:${(s.repair_commission || 0) > 0 ? 'bold' : 'normal'}">${money(s.repair_commission || 0)}</td>
        <td style="color:green;font-weight:${(s.sales_commission || 0) > 0 ? 'bold' : 'normal'}">${money(s.sales_commission || 0)}</td>
        <td style="color:#7b1fa2;font-weight:${(s.target_bonus || 0) > 0 ? 'bold' : 'normal'}">${money(s.target_bonus || 0)}</td>
        <td>${money(s.deductions || 0)}</td>
        <td>${money(s.advance_deduction || 0)}</td>
        <td><strong>${money(s.net_salary || 0)}</strong></td>
        <td>${getSalaryStatus(s.status)}</td>
      </tr>
    `;
  }).join('');

  const printWindow = window.open('', '_blank');
  printWindow.document.write(`
    <!DOCTYPE html>
    <html dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>تقرير الرواتب الشهري</title>
      <style>
        body { font-family: 'Cairo', 'Segoe UI', sans-serif; padding: 20px; background: white; color: #333; }
        h1 { text-align: center; margin-bottom: 10px; }
        .summary { display: grid; grid-template-columns: repeat(5, 1fr); gap: 15px; margin: 20px 0; }
        .summary-card { border: 1px solid #ddd; padding: 15px; text-align: center; border-radius: 8px; }
        .summary-card .value { font-size: 20px; font-weight: bold; color: #2196F3; }
        .summary-card .label { color: #666; margin-top: 5px; }
        table { width: 100%; border-collapse: collapse; margin: 20px 0; }
        th, td { border: 1px solid #ddd; padding: 10px; text-align: center; }
        th { background: #f5f5f5; font-weight: bold; }
        .total-row { background: #e8f5e9; font-weight: bold; }
        .print-btn { position: fixed; top: 16px; left: 16px; padding: 12px 28px; border: none; border-radius: 10px;
                     background: linear-gradient(135deg, #10b981, #059669); color: #fff; font-size: 15px; font-weight: 700;
                     cursor: pointer; font-family: inherit; box-shadow: 0 4px 14px rgba(16,185,129,0.35); }
        .print-btn:hover { filter: brightness(1.08); }
        @media print { body { padding: 0; } .print-btn { display: none; } }
      </style>
    </head>
    <body>
      <button class="print-btn" onclick="window.print()">🖨️ طباعة</button>
      <h1>📊 تقرير الرواتب الشهري</h1>
      <p style="text-align:center">${getMonthName(currentMonth)} ${currentYear}</p>
      <div class="summary">
        <div class="summary-card">
          <div class="value">${new Set(monthlySalaries.map(s => s.employee_id)).size}</div>
          <div class="label">عدد الموظفين${monthlySalaries.length !== new Set(monthlySalaries.map(s => s.employee_id)).size ? ` (${monthlySalaries.length} كشف — فيه رواتب أسبوعية)` : ''}</div>
        </div>
        <div class="summary-card">
          <div class="value">${money(totalNet)}</div>
          <div class="label">إجمالي الصافي</div>
        </div>
        <div class="summary-card">
          <div class="value" style="color:green">${paidCount}</div>
          <div class="label">تم الصرف</div>
        </div>
        <div class="summary-card">
          <div class="value" style="color:orange">${pendingCount}</div>
          <div class="label">قيد الانتظار</div>
        </div>
        <div class="summary-card">
          <div class="value" style="color:green">${money(totalIncentives)}</div>
          <div class="label">إجمالي الحوافز (صيانة + مبيعات + تارجت)</div>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>الموظف</th>
            <th>القسم</th>
            <th>الراتب الأساسي</th>
            <th>البدلات</th>
            <th>المكافآت</th>
            <th>عمولة الصيانة</th>
            <th>عمولة المبيعات</th>
            <th>🎯 مكافأة التارجت</th>
            <th>الخصومات</th>
            <th>خصم السلف</th>
            <th>صافي الراتب</th>
            <th>الحالة</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
          <tr class="total-row">
            <td colspan="3">الإجمالي</td>
            <td>${money(totalBase)}</td>
            <td>${money(totalAllowances)}</td>
            <td>${money(totalBonus)}</td>
            <td style="color:green">${money(totalCommission)}</td>
            <td style="color:green">${money(totalSalesComm)}</td>
            <td style="color:#7b1fa2">${money(totalTargetBonus)}</td>
            <td>${money(totalDeductions)}</td>
            <td>${money(totalAdvanceDeduction)}</td>
            <td>${money(totalNet)}</td>
            <td></td>
          </tr>
        </tbody>
      </table>    </body>
    </html>
  `);
  printWindow.document.close();
}

async function generateAttendanceReport() {
  const empId = document.getElementById('filterAttendanceEmployee')?.value;
  const dateFrom = document.getElementById('filterAttendanceFrom')?.value;
  const dateTo = document.getElementById('filterAttendanceTo')?.value;

  // جلب بيانات الحضور مع الفترات المتعددة
  try {
    let attendanceData = [...attendance];

    // إذا كان هناك فلترات، نحتاج إعادة جلب البيانات
    if (empId || dateFrom || dateTo) {
      let url = 'elos-db://employee-attendance?include_sessions=true';
      if (empId) url += `&employee_id=${empId}`;
      if (dateFrom) url += `&date=${dateFrom}`;

      const res = await fetch(url);
      if (res.ok) {
        attendanceData = await res.json();
        // تطبيق فلتر التاريخ النهائي
        if (dateTo) {
          attendanceData = attendanceData.filter(a => (a.attendance_date || a.date) <= dateTo);
        }
      }
    } else {
      // جلب جميع البيانات مع الفترات
      const res = await fetch('elos-db://employee-attendance?include_sessions=true');
      if (res.ok) {
        attendanceData = await res.json();
      }
    }

    let filtered = attendanceData;

    if (!filtered.length) {
      showToast('لا توجد بيانات حضور للطباعة', 'error');
      return;
    }

  const presentCount = filtered.filter(a => a.status === 'present').length;
  const absentCount = filtered.filter(a => a.status === 'absent').length;
  const lateCount = filtered.filter(a => a.status === 'late').length;
  const vacationCount = filtered.filter(a => a.status === 'vacation').length;
  const sickCount = filtered.filter(a => a.status === 'sick').length;

    const rows = filtered.map((a, idx) => {
      const emp = employees.find(e => e.id === a.employee_id);

      // حساب الساعات من الفترات المتعددة
      let hours = '-';
      let timeDisplay = `${a.check_in || '-'} - ${a.check_out || '-'}`;

      if (a.sessions && Array.isArray(a.sessions) && a.sessions.length > 0) {
        hours = calculateTotalWorkHours(a.sessions);
        const sessionsList = a.sessions.map(s => {
          if (s.check_in && s.check_out) {
            return `${s.check_in} - ${s.check_out}`;
          } else if (s.check_in) {
            return `${s.check_in} - ...`;
          }
          return '';
        }).filter(Boolean).join(' | ');
        timeDisplay = sessionsList || timeDisplay;
      } else {
        hours = calculateWorkHours(a.check_in, a.check_out);
      }

      return `
        <tr>
          <td>${idx + 1}</td>
          <td>${emp?.name || 'غير معروف'}</td>
          <td>${formatDate(a.attendance_date || a.date)}</td>
          <td style="font-size:11px">${timeDisplay}</td>
          <td><strong>${hours}</strong></td>
          <td>${getAttendanceStatus(a.status)}</td>
          <td>${a.notes || '-'}</td>
        </tr>
      `;
    }).join('');

  const printWindow = window.open('', '_blank');
  printWindow.document.write(`
    <!DOCTYPE html>
    <html dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>تقرير الحضور</title>
      <style>
        body { font-family: 'Cairo', 'Segoe UI', sans-serif; padding: 20px; background: white; color: #333; }
        h1 { text-align: center; margin-bottom: 10px; }
        .summary { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin: 20px 0; }
        .summary-card { border: 1px solid #ddd; padding: 12px; text-align: center; border-radius: 8px; }
        .summary-card .value { font-size: 18px; font-weight: bold; }
        .summary-card .label { color: #666; margin-top: 5px; font-size: 12px; }
        table { width: 100%; border-collapse: collapse; margin: 20px 0; }
        th, td { border: 1px solid #ddd; padding: 8px; text-align: center; }
        th { background: #f5f5f5; font-weight: bold; }
        .print-btn { position: fixed; top: 16px; left: 16px; padding: 12px 28px; border: none; border-radius: 10px;
                     background: linear-gradient(135deg, #10b981, #059669); color: #fff; font-size: 15px; font-weight: 700;
                     cursor: pointer; font-family: inherit; box-shadow: 0 4px 14px rgba(16,185,129,0.35); }
        .print-btn:hover { filter: brightness(1.08); }
        @media print { body { padding: 0; } .print-btn { display: none; } }
      </style>
    </head>
    <body>
      <button class="print-btn" onclick="window.print()">🖨️ طباعة</button>
      <h1>📋 تقرير الحضور والانصراف</h1>
      <p style="text-align:center">تاريخ الطباعة: ${new Date().toLocaleDateString('ar-EG-u-nu-latn')}</p>
      <div class="summary">
        <div class="summary-card">
          <div class="value" style="color:green">${presentCount}</div>
          <div class="label">حاضر</div>
        </div>
        <div class="summary-card">
          <div class="value" style="color:red">${absentCount}</div>
          <div class="label">غائب</div>
        </div>
        <div class="summary-card">
          <div class="value" style="color:orange">${lateCount}</div>
          <div class="label">متأخر</div>
        </div>
        <div class="summary-card">
          <div class="value" style="color:blue">${vacationCount}</div>
          <div class="label">إجازة</div>
        </div>
        <div class="summary-card">
          <div class="value" style="color:purple">${sickCount}</div>
          <div class="label">مريض</div>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>الموظف</th>
            <th>التاريخ</th>
            <th>الفترات</th>
            <th>إجمالي الساعات</th>
            <th>الحالة</th>
            <th>ملاحظات</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>    </body>
    </html>
  `);
  printWindow.document.close();
  } catch (error) {
    Logger.error('Error generating attendance report:', error);
    showToast('حدث خطأ أثناء إنشاء التقرير', 'error');
  }
}

function generateAdvancesReport() {
  const empId = document.getElementById('filterAdvanceEmployee')?.value;
  const status = document.getElementById('filterAdvanceStatus')?.value;

  let filtered = [...advances];
  if (empId) filtered = filtered.filter(a => a.employee_id == empId);
  if (status) filtered = filtered.filter(a => a.status === status);

  if (!filtered.length) {
    showToast('لا توجد بيانات سلف للطباعة', 'error');
    return;
  }

  const totalAmount = filtered.reduce((sum, a) => sum + (a.amount || 0), 0);
  const totalPaid = filtered.reduce((sum, a) => sum + (a.paid_amount || 0), 0);
  const totalRemaining = totalAmount - totalPaid;
  const pendingCount = filtered.filter(a => a.status === 'pending').length;
  const activeCount = filtered.filter(a => a.status === 'active' || a.status === 'approved').length;
  const paidCount = filtered.filter(a => a.status === 'paid').length;

  const rows = filtered.map((a, idx) => {
    const emp = employees.find(e => e.id === a.employee_id);
    const paid = a.paid_amount || 0;
    const remaining = a.amount - paid;
    return `
      <tr>
        <td>${idx + 1}</td>
        <td>${emp?.name || 'غير معروف'}</td>
        <td>${money(a.amount)}</td>
        <td>${a.installments_count || 1}</td>
        <td>${money(a.installment_amount || a.amount)}</td>
        <td style="color:green">${money(paid)}</td>
        <td style="color:red">${money(remaining)}</td>
        <td>${formatDate(a.created_at)}</td>
        <td>${getAdvanceStatus(a.status)}</td>
      </tr>
    `;
  }).join('');

  const printWindow = window.open('', '_blank');
  printWindow.document.write(`
    <!DOCTYPE html>
    <html dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>تقرير السلف</title>
      <style>
        body { font-family: 'Cairo', 'Segoe UI', sans-serif; padding: 20px; background: white; color: #333; }
        h1 { text-align: center; margin-bottom: 10px; }
        .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 15px; margin: 20px 0; }
        .summary-card { border: 1px solid #ddd; padding: 15px; text-align: center; border-radius: 8px; }
        .summary-card .value { font-size: 20px; font-weight: bold; }
        .summary-card .label { color: #666; margin-top: 5px; }
        .status-summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 15px 0; }
        .status-card { padding: 10px; text-align: center; border-radius: 6px; background: #f5f5f5; }
        table { width: 100%; border-collapse: collapse; margin: 20px 0; }
        th, td { border: 1px solid #ddd; padding: 8px; text-align: center; }
        th { background: #f5f5f5; font-weight: bold; }
        .total-row { background: #e8f5e9; font-weight: bold; }
        .print-btn { position: fixed; top: 16px; left: 16px; padding: 12px 28px; border: none; border-radius: 10px;
                     background: linear-gradient(135deg, #10b981, #059669); color: #fff; font-size: 15px; font-weight: 700;
                     cursor: pointer; font-family: inherit; box-shadow: 0 4px 14px rgba(16,185,129,0.35); }
        .print-btn:hover { filter: brightness(1.08); }
        @media print { body { padding: 0; } .print-btn { display: none; } }
      </style>
    </head>
    <body>
      <button class="print-btn" onclick="window.print()">🖨️ طباعة</button>
      <h1>💳 تقرير السلف</h1>
      <p style="text-align:center">تاريخ الطباعة: ${new Date().toLocaleDateString('ar-EG-u-nu-latn')}</p>
      <div class="summary">
        <div class="summary-card">
          <div class="value" style="color:#2196F3">${money(totalAmount)}</div>
          <div class="label">إجمالي السلف</div>
        </div>
        <div class="summary-card">
          <div class="value" style="color:green">${money(totalPaid)}</div>
          <div class="label">المسدد</div>
        </div>
        <div class="summary-card">
          <div class="value" style="color:red">${money(totalRemaining)}</div>
          <div class="label">المتبقي</div>
        </div>
      </div>
      <div class="status-summary">
        <div class="status-card">قيد الانتظار: <strong>${pendingCount}</strong></div>
        <div class="status-card">جاري السداد: <strong>${activeCount}</strong></div>
        <div class="status-card">مسددة: <strong>${paidCount}</strong></div>
      </div>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>الموظف</th>
            <th>المبلغ</th>
            <th>عدد الأقساط</th>
            <th>قيمة القسط</th>
            <th>المسدد</th>
            <th>المتبقي</th>
            <th>تاريخ الطلب</th>
            <th>الحالة</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
          <tr class="total-row">
            <td colspan="2">الإجمالي</td>
            <td>${money(totalAmount)}</td>
            <td colspan="2"></td>
            <td>${money(totalPaid)}</td>
            <td>${money(totalRemaining)}</td>
            <td colspan="2"></td>
          </tr>
        </tbody>
      </table>    </body>
    </html>
  `);
  printWindow.document.close();
}

// ═══════════════════════════════════════════════════════════════
// 🔧 تقرير عمولات الصيانة — تذاكر وعمولة كل فني
// ═══════════════════════════════════════════════════════════════
function generateCommissionsReport() {
  // مودال صغير لاختيار الفني والفترة
  document.getElementById('commReportOverlay')?.remove();
  const now = new Date();
  const curMonth = String(now.getMonth() + 1).padStart(2, '0');
  const monthNames = { '01':'يناير','02':'فبراير','03':'مارس','04':'أبريل','05':'مايو','06':'يونيو','07':'يوليو','08':'أغسطس','09':'سبتمبر','10':'أكتوبر','11':'نوفمبر','12':'ديسمبر' };

  const overlay = document.createElement('div');
  overlay.id = 'commReportOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);';
  const empOptions = employees.map(e => `<option value="${e.id}">${escapeHtml(e.name)}</option>`).join('');
  const monthOptions = Object.entries(monthNames).map(([v, n]) => `<option value="${v}" ${v === curMonth ? 'selected' : ''}>${n}</option>`).join('');
  const selStyle = 'width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-family:inherit;';

  overlay.innerHTML = `
    <div style="background:var(--card,#1e293b);border:1px solid var(--border,#334155);border-radius:16px;max-width:420px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,0.5);">
      <div style="padding:20px 24px 8px;text-align:center;">
        <div style="font-size:36px;margin-bottom:6px;">🔧</div>
        <h3 style="font-size:16px;font-weight:700;color:var(--text-primary,#f1f5f9);margin:0;">تقرير عمولات الصيانة</h3>
      </div>
      <div style="padding:8px 24px;display:grid;gap:10px;">
        <div>
          <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">الفني</label>
          <select id="commRepEmployee" style="${selStyle}"><option value="">كل الفنيين</option>${empOptions}</select>
        </div>
        <div style="display:flex;gap:8px;">
          <div style="flex:1">
            <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">الشهر</label>
            <select id="commRepMonth" style="${selStyle}"><option value="">كل الشهور</option>${monthOptions}</select>
          </div>
          <div style="width:110px">
            <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">السنة</label>
            <input id="commRepYear" type="number" value="${now.getFullYear()}" style="${selStyle}">
          </div>
        </div>
      </div>
      <div style="padding:14px 24px 20px;display:flex;gap:10px;">
        <button id="commRepCancel" style="flex:1;padding:12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;">إلغاء</button>
        <button id="commRepShow" style="flex:1;padding:12px;border-radius:10px;border:none;background:linear-gradient(135deg,#10b981,#059669);color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;">🖨️ عرض التقرير</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelector('#commRepCancel').onclick = () => overlay.remove();
  overlay.querySelector('#commRepShow').onclick = async () => {
    const empId = document.getElementById('commRepEmployee').value;
    const month = document.getElementById('commRepMonth').value;
    const year = document.getElementById('commRepYear').value || String(now.getFullYear());
    overlay.remove();
    await printCommissionsReport(empId, month, year);
  };
}

// ═══ 📊 تصدير Excel لتقارير العمولات (الصيانة + المبيعات) ═══
// نافذة التقرير about:blank فالزرار بينادي window.opener.exportCommReportExcel(id)
// والتصدير بيحصل هنا بالبيانات اللي اتحمّلت للتقرير (SheetJS بتتحمّل عند الضغط بس).
const _commExports = {};
let _commXlsxLoading = null;
function _loadCommXlsx() {
  if (window.XLSX && window.ElosStockExcel) return Promise.resolve();
  if (!_commXlsxLoading) {
    const load = (src) => new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = src; sc.onload = resolve; sc.onerror = () => reject(new Error('مكتبة Excel مش متحمّلة'));
      document.head.appendChild(sc);
    });
    _commXlsxLoading = (window.XLSX ? Promise.resolve() : load('libs/xlsx.full.min.js'))
      .then(() => window.ElosStockExcel ? null : load('js/stock-excel.js'))
      .catch(e => { _commXlsxLoading = null; throw e; });
  }
  return _commXlsxLoading;
}
function _registerCommExport(sheets, fileName) {
  const id = 'c' + Date.now() + Math.random().toString(36).slice(2, 6);
  _commExports[id] = { sheets, fileName };
  return id;
}
async function exportCommReportExcel(id) {
  const ex = _commExports[id];
  if (!ex) throw new Error('بيانات التقرير مش موجودة — افتح التقرير تاني');
  await _loadCommXlsx();
  window.ElosStockExcel.writeSheets(ex.sheets, ex.fileName);
  return true;
}
window.exportCommReportExcel = exportCommReportExcel;
// سكريبت زرار التصدير جوه نافذة التقرير
const _COMM_EXCEL_BTN_JS = `
  async function exportExcel(id, btn) {
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = '⏳ جاري التصدير...';
    try {
      await window.opener.exportCommReportExcel(id);
      btn.textContent = '✅ اتصدّر';
    } catch (e) {
      btn.textContent = old;
      alert('ماقدرناش نصدّر الملف: ' + ((e && e.message) || 'جرّب تاني'));
    }
    btn.disabled = false;
    setTimeout(() => { btn.textContent = old; }, 2500);
  }`;
const _commPeriodFile = (month, year) => month ? `${year}-${month}` : `${year}`;

async function printCommissionsReport(empId, month, year) {
  const monthNames = { '01':'يناير','02':'فبراير','03':'مارس','04':'أبريل','05':'مايو','06':'يونيو','07':'يوليو','08':'أغسطس','09':'سبتمبر','10':'أكتوبر','11':'نوفمبر','12':'ديسمبر' };
  let rows = [];
  try {
    let url = 'elos-db://technician-commissions?';
    if (empId) url += `employee_id=${empId}&`;
    if (month) url += `month=${year}-${month}&`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    rows = data.commissions || [];
    // فلترة بالسنة لو الشهر "الكل" (السيرفر مش بيفلتر بالسنة لوحدها)
    if (!month && year) rows = rows.filter(c => String(c.created_at || '').startsWith(`${year}-`));
  } catch (e) {
    Logger.error('Error loading commissions report:', e);
    return showToast('حدث خطأ أثناء تحميل بيانات العمولات', 'error');
  }

  if (!rows.length) return showToast('لا توجد عمولات للفترة المحددة', 'error');

  // تجميع حسب الفني
  const byTech = new Map();
  for (const c of rows) {
    const key = c.employee_id;
    if (!byTech.has(key)) byTech.set(key, { name: c.employee_name || `موظف #${c.employee_id}`, rows: [] });
    byTech.get(key).rows.push(c);
  }

  const stLabel = (c) => {
    if (c.status === 'reversed') return 'معكوسة (مرتجع)';
    if (c.entry_type === 'reversal') return 'خصم مرتجع';
    // صف "ضمن التارجت" (نظام تارجت الفني): جهاز اتسلّم قبل تحقيق التارجت — مفيش حافز عليه
    if (c.entry_type === 'commission' && (c.commission_amount || 0) === 0 && (c.note || '').includes('ضمن التارجت')) return c.note;
    return c.status === 'paid' ? 'مصروفة' : 'مستحقة';
  };
  let grandNet = 0, grandPaid = 0, grandPending = 0;
  const xlSummary = [], xlDetail = [];

  const sections = [...byTech.values()].map(tech => {
    const active = tech.rows.filter(c => c.status !== 'reversed');
    const net = active.reduce((s, c) => s + (c.commission_amount || 0), 0);
    const paid = active.filter(c => c.status === 'paid').reduce((s, c) => s + (c.commission_amount || 0), 0);
    const pending = active.filter(c => c.status === 'pending').reduce((s, c) => s + (c.commission_amount || 0), 0);
    // عدد الأجهزة = قيود commission فقط (مكافأة التارجت مش جهاز)
    const ticketsCount = active.filter(c => c.entry_type === 'commission').length;
    grandNet += net; grandPaid += paid; grandPending += pending;
    xlSummary.push([tech.name, ticketsCount, pending, paid, net]);

    const trs = tech.rows.map((c, i) => {
      const base = (c.commission_base != null && c.commission_base !== 0) ? c.commission_base : c.ticket_cost;
      const reversed = c.status === 'reversed';
      const xlDate = String(c.created_at || '').slice(0, 10);
      if (c.entry_type === 'target_reward') {
        xlDetail.push([tech.name, '🎯 ' + (c.note || 'مكافأة تحقيق تارجت الصيانة'), '', '', '', '', c.commission_amount || 0,
          c.status === 'paid' ? 'مصروفة' : reversed ? 'معكوسة' : 'مستحقة', xlDate]);
      } else {
        xlDetail.push([tech.name, String(c.ticket_no || '#' + c.ticket_id), [c.device_brand, c.device_model].filter(Boolean).join(' '),
          c.customer_name || '', Number(base) || 0, c.commission_pct ? Number(c.commission_pct) : '', c.commission_amount || 0, stLabel(c), xlDate]);
      }
      // 🎯 مكافأة تحقيق التارجت — صف خاص من غير بيانات تذكرة
      if (c.entry_type === 'target_reward') {
        return `
        <tr${reversed ? ' style="opacity:.55;text-decoration:line-through"' : ' style="background:#e8f5e9"'}>
          <td>${i + 1}</td>
          <td colspan="4" style="text-align:right;font-weight:700">🎯 ${escapeHtml(c.note || 'مكافأة تحقيق تارجت الصيانة')}</td>
          <td>-</td>
          <td style="font-weight:700;color:${(c.commission_amount || 0) < 0 ? '#c62828' : '#2e7d32'}">${money(c.commission_amount || 0)}</td>
          <td>${c.status === 'paid' ? 'مصروفة' : reversed ? 'معكوسة' : 'مستحقة'}</td>
          <td>${formatDate(c.created_at)}</td>
        </tr>`;
      }
      return `
        <tr${reversed ? ' style="opacity:.55;text-decoration:line-through"' : ''}>
          <td>${i + 1}</td>
          <td>${escapeHtml(c.ticket_no || '#' + c.ticket_id)}</td>
          <td>${escapeHtml([c.device_brand, c.device_model].filter(Boolean).join(' ') || '-')}</td>
          <td>${escapeHtml(c.customer_name || '-')}</td>
          <td>${money(base)}</td>
          <td>${c.commission_pct ? c.commission_pct + '%' : '-'}</td>
          <td style="font-weight:700;color:${(c.commission_amount || 0) < 0 ? '#c62828' : '#2e7d32'}">${money(c.commission_amount || 0)}</td>
          <td>${stLabel(c)}</td>
          <td>${formatDate(c.created_at)}</td>
        </tr>`;
    }).join('');

    return `
      <h2 style="margin:24px 0 4px;font-size:16px">👨‍🔧 ${escapeHtml(tech.name)}</h2>
      <div style="font-size:13px;color:#555;margin-bottom:8px">
        ${ticketsCount} تذكرة •
        مستحق (لسه ماتصرفش): <strong style="color:#e65100">${money(pending)}</strong> •
        اتصرف: <strong style="color:#2e7d32">${money(paid)}</strong> •
        الصافي: <strong>${money(net)}</strong> ج.م
      </div>
      <table>
        <thead>
          <tr>
            <th>#</th><th>التذكرة</th><th>الجهاز</th><th>العميل</th>
            <th>أجرة الصيانة (أساس العمولة)</th><th>النسبة</th><th>العمولة</th><th>الحالة</th><th>التاريخ</th>
          </tr>
        </thead>
        <tbody>${trs}</tbody>
      </table>`;
  }).join('');

  const periodLabel = month ? `${monthNames[month] || month} ${year}` : `سنة ${year}`;
  const xlId = _registerCommExport([
    { sheet: 'ملخص', title: `تقرير عمولات الصيانة — ${periodLabel}`,
      headers: ['الفني', 'عدد التذاكر', 'مستحق (لسه ماتصرفش)', 'مصروف', 'الصافي'],
      rows: xlSummary, totalsRow: ['الإجمالي', xlSummary.reduce((a, r) => a + r[1], 0), grandPending, grandPaid, grandNet],
      textCols: [], moneyCols: [2, 3, 4] },
    { sheet: 'التفاصيل', title: `تفاصيل عمولات الصيانة — ${periodLabel}`,
      headers: ['الفني', 'التذكرة', 'الجهاز', 'العميل', 'أجرة الصيانة (أساس العمولة)', 'النسبة %', 'العمولة', 'الحالة', 'التاريخ'],
      rows: xlDetail, totalsRow: null, textCols: [1], moneyCols: [4, 6] }
  ], `عمولات_الصيانة_${_commPeriodFile(month, year)}.xlsx`);
  const printWindow = window.open('', '_blank');
  printWindow.document.write(`
    <!DOCTYPE html>
    <html dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>تقرير عمولات الصيانة</title>
      <style>
        body { font-family: 'Cairo', 'Segoe UI', sans-serif; padding: 20px; background: white; color: #333; }
        h1 { text-align: center; margin-bottom: 6px; }
        table { width: 100%; border-collapse: collapse; margin: 8px 0 16px; }
        th, td { border: 1px solid #ddd; padding: 8px; text-align: center; font-size: 12px; }
        th { background: #f5f5f5; font-weight: bold; }
        .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 16px 0; }
        .summary-card { border: 1px solid #ddd; padding: 12px; text-align: center; border-radius: 8px; }
        .summary-card .value { font-size: 18px; font-weight: bold; }
        .summary-card .label { color: #666; margin-top: 4px; font-size: 12px; }
        .print-btn { position: fixed; top: 16px; left: 16px; padding: 12px 28px; border: none; border-radius: 10px;
                     background: linear-gradient(135deg, #10b981, #059669); color: #fff; font-size: 15px; font-weight: 700;
                     cursor: pointer; font-family: inherit; box-shadow: 0 4px 14px rgba(16,185,129,0.35); }
        .print-btn:hover { filter: brightness(1.08); }
        .xl-btn { left: 150px; background: linear-gradient(135deg, #16a34a, #15803d); box-shadow: 0 4px 14px rgba(22,163,74,0.35); }
        @media print { body { padding: 0; } .print-btn { display: none; } }
      </style>
    </head>
    <body>
      <button class="print-btn" onclick="window.print()">🖨️ طباعة</button>
      <button class="print-btn xl-btn" onclick="exportExcel('${xlId}', this)">📊 تصدير Excel</button>
      <script>${_COMM_EXCEL_BTN_JS}<\/script>
      <h1>🔧 تقرير عمولات الصيانة</h1>
      <p style="text-align:center;color:#555">${periodLabel} — تاريخ الطباعة: ${new Date().toLocaleDateString('ar-EG-u-nu-latn')}</p>
      <div class="summary">
        <div class="summary-card"><div class="value" style="color:#e65100">${money(grandPending)}</div><div class="label">إجمالي المستحق (لسه ماتصرفش)</div></div>
        <div class="summary-card"><div class="value" style="color:#2e7d32">${money(grandPaid)}</div><div class="label">إجمالي المصروف</div></div>
        <div class="summary-card"><div class="value">${money(grandNet)}</div><div class="label">الصافي الكلي</div></div>
      </div>
      ${sections}
    </body>
    </html>
  `);
  printWindow.document.close();
}

// ═══════════════════════════════════════════════════════════════
// 💰 تقرير عمولات المبيعات — فواتير وعمولة كل بائع + تحقيق التارجت
// (نفس نمط تقرير عمولات الصيانة)
// ═══════════════════════════════════════════════════════════════
function generateSalesCommissionsReport() {
  document.getElementById('salesCommRepOverlay')?.remove();
  const now = new Date();
  const curMonth = String(now.getMonth() + 1).padStart(2, '0');
  const monthNames = { '01':'يناير','02':'فبراير','03':'مارس','04':'أبريل','05':'مايو','06':'يونيو','07':'يوليو','08':'أغسطس','09':'سبتمبر','10':'أكتوبر','11':'نوفمبر','12':'ديسمبر' };

  const overlay = document.createElement('div');
  overlay.id = 'salesCommRepOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);';

  // البائعين = اللي ليهم نسبة عمولة مبيعات أو تارجت (والباقي متاح برضه من "كل الموظفين")
  const empOptions = employees.map(e => `<option value="${e.id}">${escapeHtml(e.name)}${(e.sales_commission_pct > 0 || e.monthly_target > 0) ? ' 💰' : ''}</option>`).join('');
  const monthOptions = Object.entries(monthNames).map(([v, n]) => `<option value="${v}" ${v === curMonth ? 'selected' : ''}>${n}</option>`).join('');
  const selStyle = 'width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-family:inherit;';

  overlay.innerHTML = `
    <div style="background:var(--card,#1e293b);border:1px solid var(--border,#334155);border-radius:16px;max-width:420px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,0.5);">
      <div style="padding:20px 24px 8px;text-align:center;">
        <div style="font-size:36px;margin-bottom:6px;">💰</div>
        <h3 style="font-size:16px;font-weight:700;color:var(--text-primary,#f1f5f9);margin:0;">تقرير عمولات المبيعات</h3>
      </div>
      <div style="padding:8px 24px;display:grid;gap:10px;">
        <div>
          <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">البائع</label>
          <select id="salesCommRepEmployee" style="${selStyle}"><option value="">كل البائعين</option>${empOptions}</select>
        </div>
        <div style="display:flex;gap:8px;">
          <div style="flex:1">
            <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">الشهر</label>
            <select id="salesCommRepMonth" style="${selStyle}"><option value="">كل الشهور</option>${monthOptions}</select>
          </div>
          <div style="width:110px">
            <label style="font-size:12px;font-weight:600;color:var(--text-secondary,#94a3b8);display:block;margin-bottom:4px;">السنة</label>
            <input id="salesCommRepYear" type="number" value="${now.getFullYear()}" style="${selStyle}">
          </div>
        </div>
      </div>
      <div style="padding:14px 24px 20px;display:flex;gap:10px;">
        <button id="salesCommRepCancel" style="flex:1;padding:12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;">إلغاء</button>
        <button id="salesCommRepShow" style="flex:1;padding:12px;border-radius:10px;border:none;background:linear-gradient(135deg,#3b82f6,#2563eb);color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;">🖨️ عرض التقرير</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelector('#salesCommRepCancel').onclick = () => overlay.remove();
  overlay.querySelector('#salesCommRepShow').onclick = async () => {
    const empId = document.getElementById('salesCommRepEmployee').value;
    const month = document.getElementById('salesCommRepMonth').value;
    const year = document.getElementById('salesCommRepYear').value || String(now.getFullYear());
    overlay.remove();
    await printSalesCommissionsReport(empId, month, year);
  };
}

async function printSalesCommissionsReport(empId, month, year) {
  const monthNames = { '01':'يناير','02':'فبراير','03':'مارس','04':'أبريل','05':'مايو','06':'يونيو','07':'يوليو','08':'أغسطس','09':'سبتمبر','10':'أكتوبر','11':'نوفمبر','12':'ديسمبر' };
  let rows = [];
  try {
    let url = 'elos-db://sales-commissions?';
    if (empId) url += `employee_id=${empId}&`;
    if (month) url += `month=${year}-${month}&`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    rows = data.commissions || [];
    if (!month && year) rows = rows.filter(c => String(c.created_at || '').startsWith(`${year}-`));
  } catch (e) {
    Logger.error('Error loading sales commissions report:', e);
    return showToast('حدث خطأ أثناء تحميل بيانات العمولات', 'error');
  }

  if (!rows.length) return showToast('لا توجد عمولات مبيعات للفترة المحددة', 'error');

  // تجميع حسب البائع
  const bySeller = new Map();
  for (const c of rows) {
    const key = c.employee_id;
    if (!bySeller.has(key)) bySeller.set(key, { id: key, name: c.employee_name || `موظف #${c.employee_id}`, rows: [] });
    bySeller.get(key).rows.push(c);
  }

  // 🎯 تحقيق التارجت لكل بائع (لو شهر محدد) — من نفس مصدر حساب الراتب
  const targetsBySeller = new Map();
  if (month) {
    for (const seller of bySeller.values()) {
      try {
        const tRes = await fetch(`elos-db://employee-sales-summary?employee_id=${seller.id}&year=${year}&month=${parseInt(month)}`);
        if (tRes.ok) targetsBySeller.set(seller.id, (await tRes.json()).target);
      } catch (e) { /* التقرير يكمل بدون التارجت */ }
    }
  }

  const typeLabel = { device: '📱 جهاز', accessory: '🎧 إكسسوار', repair_part: '🔧 قطعة غيار' };
  const typeText = { device: 'جهاز', accessory: 'إكسسوار', repair_part: 'قطعة غيار' };
  const stLabel = (c) => c.entry_type === 'reversal' ? 'خصم مرتجع' : c.status === 'paid' ? 'مصروفة' : 'مستحقة';
  let grandNet = 0, grandPaid = 0, grandPending = 0;
  const xlSummary = [], xlDetail = [];

  const sections = [...bySeller.values()].map(seller => {
    const net = seller.rows.reduce((s, c) => s + (c.commission_amount || 0), 0);
    const paid = seller.rows.filter(c => c.status === 'paid').reduce((s, c) => s + (c.commission_amount || 0), 0);
    const pending = seller.rows.filter(c => c.status === 'pending').reduce((s, c) => s + (c.commission_amount || 0), 0);
    const salesCount = seller.rows.filter(c => c.entry_type !== 'reversal').length;
    grandNet += net; grandPaid += paid; grandPending += pending;

    // سطر التارجت (لو متاح)
    let targetLine = '';
    const t = targetsBySeller.get(seller.id);
    if (t && (t.target_amount || 0) > 0) {
      const hit = t.achieved >= t.target_amount;
      targetLine = `
        <div style="font-size:13px;margin-bottom:8px;padding:8px 12px;border-radius:8px;background:${hit ? '#e8f5e9' : '#fff3e0'};border:1px solid ${hit ? '#a5d6a7' : '#ffcc80'}">
          🎯 التارجت${scopeLabel(t.scope)}: <strong>${money(t.target_amount)}</strong> — حقق <strong>${money(t.achieved)}</strong> ج.م (${t.achieved_pct}%)
          ${hit ? `✅ <strong style="color:#2e7d32">متحقق — المكافأة: ${money(t.projected_bonus)} ج.م</strong>` : '⏳ لسه ماتحققش'}
        </div>`;
    }

    // 📊 صفوف التفاصيل للإكسل: سطر لكل صنف
    seller.rows.forEach(c => {
      xlDetail.push([seller.name, String(c.created_at || '').slice(0, 10), String(c.invoice_number || ''),
        typeText[c.sale_type] || c.sale_type || '', c.item_name || typeText[c.sale_type] || '', String(c.item_code || ''),
        c.item_qty != null ? Number(c.item_qty) : '', c.item_sale_price != null ? Number(c.item_sale_price) : '',
        Number(c.profit_base) || 0, c.commission_pct != null ? Number(c.commission_pct) : '', c.commission_amount || 0, stLabel(c)]);
    });
    const tg = targetsBySeller.get(seller.id);
    xlSummary.push([seller.name, salesCount, pending, paid, net,
      tg && (tg.target_amount || 0) > 0 ? tg.target_amount : '', tg && (tg.target_amount || 0) > 0 ? tg.achieved : '']);

    // 🧾 تجميع الصفوف بالفاتورة (بدون فاتورة = صف مفرد)، بترتيب أول ظهور
    const groups = [];
    const byInv = new Map();
    for (const c of seller.rows) {
      const inv = c.invoice_number ? String(c.invoice_number) : '';
      if (inv && byInv.has(inv)) { byInv.get(inv).rows.push(c); continue; }
      const g = { inv, rows: [c] };
      groups.push(g);
      if (inv) byInv.set(inv, g);
    }
    const commCell = (c) => `<td style="font-weight:700;color:${(c.commission_amount || 0) < 0 ? '#c62828' : '#2e7d32'}">${money(c.commission_amount || 0)}</td>`;
    const itemName = (c) => `${escapeHtml(typeLabel[c.sale_type] || c.sale_type || '')} ${c.item_name ? '— ' + escapeHtml(c.item_name) : ''}`;
    let rowNo = 0;
    const trs = groups.map((g, gi) => {
      rowNo++;
      if (g.rows.length === 1) {
        const c = g.rows[0];
        return `
        <tr${c.entry_type === 'reversal' ? ' style="background:#ffebee"' : ''}>
          <td>${rowNo}</td>
          <td>${formatDate(c.created_at)}</td>
          <td>${escapeHtml(c.invoice_number || '-')}</td>
          <td style="text-align:right">${itemName(c)}</td>
          <td>${escapeHtml(c.item_code || '—')}</td>
          <td>${c.item_qty != null ? c.item_qty : '—'}</td>
          <td>${c.item_sale_price != null ? money(c.item_sale_price) : '—'}</td>
          <td>${money(c.profit_base || 0)}</td>
          <td>${c.commission_pct}%</td>
          ${commCell(c)}
          <td>${stLabel(c)}</td>
        </tr>`;
      }
      const gid = `g${seller.id}_${gi}`;
      const labels = [...new Set(g.rows.map(stLabel))];
      const itemsCount = g.rows.filter(c => c.entry_type !== 'reversal').length;
      const gProfit = g.rows.reduce((s, c) => s + (c.profit_base || 0), 0);
      const gComm = g.rows.reduce((s, c) => s + (c.commission_amount || 0), 0);
      const head = `
        <tr class="inv-head" style="background:#f0f4ff;font-weight:700">
          <td>${rowNo}</td>
          <td>${formatDate(g.rows[0].created_at)}</td>
          <td>${escapeHtml(g.inv)}</td>
          <td style="text-align:right"><button type="button" class="tg closed" data-g="${gid}" onclick="toggleInv(this)" title="عرض/إخفاء الأصناف">▾</button> ${itemsCount} أصناف</td>
          <td>—</td><td>—</td><td>—</td>
          <td>${money(gProfit)}</td>
          <td>—</td>
          <td style="font-weight:700;color:${gComm < 0 ? '#c62828' : '#2e7d32'}">${money(gComm)}</td>
          <td>${labels.length === 1 ? escapeHtml(labels[0]) : 'متنوعة'}</td>
        </tr>`;
      const items = g.rows.map(c => `
        <tr class="inv-item hidden" data-g="${gid}" style="${c.entry_type === 'reversal' ? 'background:#ffebee' : 'background:#fafafa'}">
          <td></td><td></td><td></td>
          <td style="text-align:right;padding-right:22px">${itemName(c)}</td>
          <td>${escapeHtml(c.item_code || '—')}</td>
          <td>${c.item_qty != null ? c.item_qty : '—'}</td>
          <td>${c.item_sale_price != null ? money(c.item_sale_price) : '—'}</td>
          <td>${money(c.profit_base || 0)}</td>
          <td>${c.commission_pct}%</td>
          ${commCell(c)}
          <td>${stLabel(c)}</td>
        </tr>`).join('');
      return head + items;
    }).join('');

    return `
      <h2 style="margin:24px 0 4px;font-size:16px">🧑‍💼 ${escapeHtml(seller.name)}</h2>
      <div style="font-size:13px;color:#555;margin-bottom:8px">
        ${salesCount} عملية بيع •
        مستحق (لسه ماتصرفش): <strong style="color:#e65100">${money(pending)}</strong> •
        اتصرف: <strong style="color:#2e7d32">${money(paid)}</strong> •
        الصافي: <strong>${money(net)}</strong> ج.م
      </div>
      ${targetLine}
      <table>
        <thead>
          <tr>
            <th>#</th><th>التاريخ</th><th>الفاتورة</th><th>الصنف</th><th>الكود / IMEI</th><th>الكمية</th><th>سعر البيع</th>
            <th>ربح الصنف (أساس العمولة)</th><th>النسبة</th><th>العمولة</th><th>الحالة</th>
          </tr>
        </thead>
        <tbody>${trs}</tbody>
      </table>`;
  }).join('');

  const periodLabel = month ? `${monthNames[month] || month} ${year}` : `سنة ${year}`;
  const hasTarget = xlSummary.some(r => r[5] !== '');
  const xlId = _registerCommExport([
    { sheet: 'ملخص', title: `تقرير عمولات المبيعات — ${periodLabel}`,
      headers: ['البائع', 'عدد عمليات البيع', 'مستحق (لسه ماتصرفش)', 'مصروف', 'الصافي'].concat(hasTarget ? ['التارجت', 'المحقق'] : []),
      rows: xlSummary.map(r => hasTarget ? r : r.slice(0, 5)),
      totalsRow: ['الإجمالي', xlSummary.reduce((a, r) => a + r[1], 0), grandPending, grandPaid, grandNet].concat(hasTarget ? ['', ''] : []),
      textCols: [], moneyCols: hasTarget ? [2, 3, 4, 5, 6] : [2, 3, 4] },
    { sheet: 'التفاصيل', title: `تفاصيل عمولات المبيعات (سطر لكل صنف) — ${periodLabel}`,
      headers: ['البائع', 'التاريخ', 'الفاتورة', 'النوع', 'اسم الصنف', 'الكود / IMEI', 'الكمية', 'سعر البيع', 'ربح الصنف', 'النسبة %', 'العمولة', 'الحالة'],
      rows: xlDetail, totalsRow: null, textCols: [2, 5], moneyCols: [7, 8, 10] }
  ], `عمولات_المبيعات_${_commPeriodFile(month, year)}.xlsx`);
  const printWindow = window.open('', '_blank');
  printWindow.document.write(`
    <!DOCTYPE html>
    <html dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>تقرير عمولات المبيعات</title>
      <style>
        body { font-family: 'Cairo', 'Segoe UI', sans-serif; padding: 20px; background: white; color: #333; }
        h1 { text-align: center; margin-bottom: 6px; }
        table { width: 100%; border-collapse: collapse; margin: 8px 0 16px; }
        th, td { border: 1px solid #ddd; padding: 8px; text-align: center; font-size: 12px; }
        th { background: #f5f5f5; font-weight: bold; }
        .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 16px 0; }
        .summary-card { border: 1px solid #ddd; padding: 12px; text-align: center; border-radius: 8px; }
        .summary-card .value { font-size: 18px; font-weight: bold; }
        .summary-card .label { color: #666; margin-top: 4px; font-size: 12px; }
        .print-btn { position: fixed; top: 16px; left: 16px; padding: 12px 28px; border: none; border-radius: 10px;
                     background: linear-gradient(135deg, #3b82f6, #2563eb); color: #fff; font-size: 15px; font-weight: 700;
                     cursor: pointer; font-family: inherit; box-shadow: 0 4px 14px rgba(59,130,246,0.35); }
        .print-btn:hover { filter: brightness(1.08); }
        .xl-btn { left: 150px; background: linear-gradient(135deg, #16a34a, #15803d); box-shadow: 0 4px 14px rgba(22,163,74,0.35); }
        .tg { border: 1px solid #99a; background: #fff; border-radius: 6px; cursor: pointer; font-size: 13px; padding: 0 7px; margin-left: 6px; transition: transform .15s; }
        .tg.closed { transform: rotate(90deg); }
        tr.inv-item.hidden { display: none; }
        @media print { body { padding: 0; } .print-btn, .tg { display: none; } tr.inv-item.hidden { display: table-row; } }
      </style>
    </head>
    <body>
      <button class="print-btn" onclick="window.print()">🖨️ طباعة</button>
      <button class="print-btn xl-btn" onclick="exportExcel('${xlId}', this)">📊 تصدير Excel</button>
      <script>${_COMM_EXCEL_BTN_JS}
        function toggleInv(b) {
          const closed = b.classList.toggle('closed');
          document.querySelectorAll('tr.inv-item[data-g="' + b.dataset.g + '"]').forEach(r => r.classList.toggle('hidden', closed));
        }
      <\/script>
      <h1>💰 تقرير عمولات المبيعات</h1>
      <p style="text-align:center;color:#555">${periodLabel} — تاريخ الطباعة: ${new Date().toLocaleDateString('ar-EG-u-nu-latn')}</p>
      <div class="summary">
        <div class="summary-card"><div class="value" style="color:#e65100">${money(grandPending)}</div><div class="label">إجمالي المستحق (لسه ماتصرفش)</div></div>
        <div class="summary-card"><div class="value" style="color:#2e7d32">${money(grandPaid)}</div><div class="label">إجمالي المصروف</div></div>
        <div class="summary-card"><div class="value">${money(grandNet)}</div><div class="label">الصافي الكلي</div></div>
      </div>
      ${sections}
      <p style="font-size:11px;color:#888;margin-top:8px">* الصفوف الحمرا = خصومات مرتجعات (بتتخصم من عمولة البائع تلقائياً). العمولة محسوبة على ربح الصنف بعد الخصم.</p>
    </body>
    </html>
  `);
  printWindow.document.close();
}

// ═══════════════════════════════════════════════════════════════
// 🛠️ UTILITY FUNCTIONS
// ═══════════════════════════════════════════════════════════════
function populateEmployeeSelects() {
  const selects = [
    'salaryEmployeeId', 'advanceEmployeeId', 'deductionEmployeeId', 'bonusEmployeeId', 'vacationEmployeeId',
    'attendanceEmployeeId', 'filterSalaryEmployee', 'filterAdvanceEmployee',
    'filterVacationEmployee', 'filterAttendanceEmployee'
  ];

  const options = employees.map(e => `<option value="${e.id}">${e.name}</option>`).join('');

  // 📅 مودال الراتب: الموظف الأسبوعي متعلّم عشان يبان إن الفترة أسبوع
  const salaryOptions = employees.map(e => `<option value="${e.id}">${e.name}${isWeeklyEmp(e) ? ' (أسبوعي)' : ''}</option>`).join('');

  selects.forEach(id => {
    const select = document.getElementById(id);
    if (select) {
      const firstOption = select.querySelector('option');
      select.innerHTML = (firstOption ? firstOption.outerHTML : '<option value="">الكل</option>') + (id === 'salaryEmployeeId' ? salaryOptions : options);
    }
  });
}

function updateDepartmentsList() {
  const departments = [...new Set(employees.map(e => e.department).filter(Boolean))];

  // Update datalist
  const datalist = document.getElementById('departmentsList');
  if (datalist) {
    datalist.innerHTML = departments.map(d => `<option value="${d}">`).join('');
  }

  // Update filter
  const filter = document.getElementById('filterDepartment');
  if (filter) {
    const options = departments.map(d => `<option value="${d}">${d}</option>`).join('');
    filter.innerHTML = '<option value="">الكل</option>' + options;
  }
}

function money(num) {
  return window.fmtMoney
    ? window.fmtMoney(num, { abbrev: false, currency: false })
    : Number(num || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: elosDp() });
}

function formatDate(dateString) {
  if (!dateString) return '-';
  return new Date(dateString).toLocaleDateString('ar-EG-u-nu-latn');
}

function getMonthName(month) {
  const months = {
    '01': 'يناير', '02': 'فبراير', '03': 'مارس', '04': 'أبريل',
    '05': 'مايو', '06': 'يونيو', '07': 'يوليو', '08': 'أغسطس',
    '09': 'سبتمبر', '10': 'أكتوبر', '11': 'نوفمبر', '12': 'ديسمبر'
  };
  return months[month] || month;
}

// ═══════════════════════════════════════════════════════════════
// 📅 الراتب الأسبوعي — مساعدات العرض (js/pay-week.js)
// ═══════════════════════════════════════════════════════════════

function isWeeklyEmp(emp) { return !!emp && emp.pay_cycle === 'weekly'; }

/** صف راتب أسبوعي؟ */
function isWeekSalaryRow(s) { return !!(window.ElosPayWeek && window.ElosPayWeek.isWeekRow(s)); }

/** «شهري»/«أسبوعي» للعرض */
function payCycleLabel(emp) { return isWeeklyEmp(emp) ? 'أسبوعي' : 'شهري'; }

/** فترة صف الراتب: أسبوع → «أسبوع 7–13 نوفمبر 2026» · شهر → «نوفمبر/2026» زي ما كان */
function salaryPeriodText(s, sep) {
  const wk = window.ElosPayWeek ? window.ElosPayWeek.rowWeekLabel(s) : null;
  return wk || `${getMonthName(s.month)}${sep == null ? '/' : sep}${s.year}`;
}

/** اليوم المحلي YYYY-MM-DD (مش toISOString — بيرجّع يوم امبارح بعد نص الليل) */
function localYmd(d) {
  d = d || new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function payWeekStart() { const W = window.ElosPayWeek; return W && W.weekStart ? W.weekStart() : 6; }

function getStatusLabel(status) {
  const labels = { 'active': 'نشط', 'inactive': 'غير نشط', 'suspended': 'معلق' };
  return labels[status] || 'نشط';
}

function getSalaryStatus(status) {
  const labels = { 'pending': 'قيد الانتظار', 'paid': 'مصروف' };
  return labels[status] || 'قيد الانتظار';
}

function getAdvanceStatus(status) {
  const labels = {
    'pending': 'قيد الانتظار', 'approved': 'موافق عليها',
    'active': 'جاري السداد', 'paid': 'مسددة', 'rejected': 'مرفوضة'
  };
  return labels[status] || status;
}

function getVacationType(type) {
  const labels = {
    'annual': 'سنوية', 'sick': 'مرضية',
    'emergency': 'طارئة', 'unpaid': 'بدون راتب'
  };
  return labels[type] || type;
}

function getVacationStatus(status) {
  const labels = { 'pending': 'قيد الانتظار', 'approved': 'موافق عليها', 'rejected': 'مرفوضة' };
  return labels[status] || status;
}

function getAttendanceStatus(status) {
  const labels = {
    'present': 'حاضر', 'absent': 'غائب', 'late': 'متأخر',
    'vacation': 'إجازة', 'sick': 'مريض'
  };
  return labels[status] || status;
}

// ✅ دقائق فترة عمل واحدة — لو الانصراف "أصغر" من الحضور نعتبرها وردية ليلية
//    بتعدي نص الليل (+24 ساعة) بدل ما ساعاتها كانت بتضيع
function sessionMinutes(checkIn, checkOut) {
  if (!checkIn || !checkOut) return 0;
  const [inH, inM] = checkIn.split(':').map(Number);
  const [outH, outM] = checkOut.split(':').map(Number);
  if ([inH, inM, outH, outM].some(n => isNaN(n))) return 0;
  let diff = (outH * 60 + outM) - (inH * 60 + inM);
  if (diff < 0) diff += 24 * 60; // وردية بتعدي نص الليل
  return diff;
}

function calculateWorkHours(checkIn, checkOut) {
  const diff = sessionMinutes(checkIn, checkOut);
  if (diff <= 0) return '-';

  const hours = Math.floor(diff / 60);
  const mins = diff % 60;
  return `${hours}س ${mins}د`;
}

// حساب إجمالي ساعات العمل من عدة فترات
function calculateTotalWorkHours(sessions) {
  if (!sessions || !Array.isArray(sessions) || sessions.length === 0) return '-';

  let totalMinutes = 0;
  sessions.forEach(session => {
    totalMinutes += sessionMinutes(session.check_in, session.check_out);
  });

  if (totalMinutes <= 0) return '-';

  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hours}س ${mins}د`;
}

function showToast(message, type = 'success') {
  document.querySelectorAll('.toast').forEach(t => t.remove());

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `<span>${type === 'success' ? '✓' : type === 'error' ? '✕' : '⚠'}</span> ${escapeHtml(message)}`;
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.style.animation = 'toastIn 0.3s reverse';
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

// ═══════════════════════════════════════════════════════════════
// 📝 EVENT LISTENERS
// ═══════════════════════════════════════════════════════════════
// Close modals on outside click
['employeeModal', 'salaryModal', 'advanceModal', 'vacationModal', 'attendanceModal', 'profileModal'].forEach(id => {
  document.getElementById(id)?.addEventListener('click', (e) => {
    if (e.target.id === id) {
      document.getElementById(id).classList.remove('active');
    }
  });
});

// ═══════════════════════════════════════════════════════════════
// 🚀 INITIALIZATION
// ═══════════════════════════════════════════════════════════════
(async function init() {
  Logger.log('👥 ELOS Employees System v2.1 - Initializing...');

  // تعيين السنة الحالية في الفلاتر
  const currentYear = new Date().getFullYear();
  const filterYearInput = document.getElementById('filterSalaryYear');
  const salaryYearInput = document.getElementById('salaryYear');

  if (filterYearInput && !filterYearInput.value) {
    filterYearInput.value = currentYear;
  }
  if (salaryYearInput && !salaryYearInput.value) {
    salaryYearInput.value = currentYear;
  }

  await loadEmployees();
  await loadSalaries();
  await loadAdvances();
  await loadDeductions();
  await loadVacations();
  await loadAttendance();
  await loadStats();

  applyEmployeesSimpleMode();
  refreshEmployeeIcons(document.body);

  Logger.log('✅ ELOS Employees System Ready!');
})();

// ═══════════════════════════════════════════════════════════════
// 📱 تفعيل موبايل للموظف (P3 D4) — دعوة بكود 6 أرقام + كود المحل + QR
//    التصميم: docs/v5/P3-members-permissions-design.md §4.2 (قرار 3: حد الخصم الافتراضي 5%)
//    المسار المحلي /mobile-link/invite للمدير بس (السيرفر بيتأكد من الجلسة).
// ═══════════════════════════════════════════════════════════════
function isEmployeesAdmin() {
  try {
    const u = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || 'null') || {};
    return u.role === 'admin';
  } catch (_) { return false; }
}

function mobileInviteHeaders() {
  const h = { 'Content-Type': 'application/json', 'X-Elos-Local': window.ELOS_LOCAL_TOKEN || localStorage.getItem('ELOS_LOCAL_TOKEN') || '' };
  const sid = localStorage.getItem('sessionId');
  if (sid) h['x-session-id'] = sid;
  return h;
}

function ensureQrLib() {
  if (typeof window.qrcode === 'function') return Promise.resolve(true);
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
    s.onload = () => resolve(typeof window.qrcode === 'function');
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}

function closeMobileInviteModal() {
  const m = document.getElementById('mobileInviteModal');
  if (m) m.remove();
}

async function openMobileInviteModal(employeeId) {
  if (!isEmployeesAdmin()) { if (typeof showToast === 'function') showToast('الخاصية دي للمدير بس', 'error'); return; }
  const emp = employees.find(e => e.id === employeeId);
  if (!emp) return;
  closeMobileInviteModal();

  // اليوزرز اللي ينفع يتربطوا: نشطين، مش مدير، ومش مربوطين بموظف تاني
  let users = [];
  try {
    if (!_usersCache) {
      const res = await fetch('elos-db://users');
      if (res.ok) _usersCache = await res.json();
    }
    users = (_usersCache || []).filter(u => u.is_active !== 0 && u.role !== 'admin' && (!u.employee_id || u.employee_id === employeeId));
  } catch (_) { users = []; }
  const linked = users.find(u => u.employee_id === employeeId);
  const userOptions = users.map(u => `<option value="${u.id}" ${linked && linked.id === u.id ? 'selected' : ''}>${escapeHtml(u.display_name || u.username)} (${escapeHtml(u.username)})</option>`).join('');

  const modal = document.createElement('div');
  modal.id = 'mobileInviteModal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10050;display:flex;align-items:center;justify-content:center;padding:20px;';
  modal.innerHTML = `
    <div style="background:var(--bg-secondary,#fff);color:var(--text-primary,#111);border:1px solid var(--border,#e5e7eb);border-radius:14px;max-width:520px;width:100%;max-height:90vh;overflow-y:auto;box-shadow:0 10px 40px rgba(0,0,0,0.3);" dir="rtl">
      <div style="display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid var(--border,#e5e7eb);">
        <h3 style="margin:0;font-size:16px;">📱 تفعيل موبايل للموظف — ${escapeHtml(emp.name)}</h3>
        <button onclick="closeMobileInviteModal()" aria-label="إغلاق"
          style="margin-inline-start:auto;background:none;border:none;font-size:22px;cursor:pointer;color:var(--text-secondary,#666);">&times;</button>
      </div>
      <div id="mobileInviteBody" style="padding:16px 18px;display:flex;flex-direction:column;gap:12px;">
        <label style="font-size:13px;">الدور
          <select id="miRole" class="form-input" style="width:100%;margin-top:4px;">
            <option value="salesperson" selected>بائع</option>
            <option value="manager">مدير فرع</option>
          </select>
        </label>
        <div style="font-size:13px;">حساب الكمبيوتر اللي هيتنفّذ بيه شغله
          <label style="display:flex;gap:6px;align-items:center;margin-top:6px;">
            <input type="radio" name="miMode" value="shadow" ${linked ? '' : 'checked'} onchange="toggleMiUser()"> يوزر جديد للموبايل (بيتعمل لوحده بعد التفعيل)
          </label>
          <label style="display:flex;gap:6px;align-items:center;margin-top:4px;">
            <input type="radio" name="miMode" value="existing" ${linked ? 'checked' : ''} ${users.length ? '' : 'disabled'} onchange="toggleMiUser()"> يوزر موجود
          </label>
          <select id="miUser" class="form-input" style="width:100%;margin-top:6px;${linked ? '' : 'display:none;'}">${userOptions || '<option value="">— مفيش يوزرز متاحين —</option>'}</select>
        </div>
        <label style="font-size:13px;">أقصى خصم مسموح (%)
          <input type="number" id="miDiscount" class="form-input" min="0" max="100" step="0.5" value="5" style="width:100%;margin-top:4px;">
          <span style="font-size:11px;color:var(--text-secondary,#666);">للبائع: 0 بيتحسب 5% (البائع عمره ما يطلع بخصم مفتوح).</span>
        </label>
        <div id="miError" style="display:none;padding:10px;border-radius:8px;background:rgba(239,68,68,0.1);color:#EF4444;font-size:13px;"></div>
        <button id="miSubmit" class="btn btn-primary" onclick="submitMobileInvite(${employeeId})" style="padding:10px;border-radius:10px;">إنشاء كود التفعيل</button>
      </div>
    </div>`;
  modal.addEventListener('click', (e) => { if (e.target === modal) closeMobileInviteModal(); });
  document.body.appendChild(modal);
}

function toggleMiUser() {
  const mode = document.querySelector('input[name="miMode"]:checked');
  const sel = document.getElementById('miUser');
  if (sel) sel.style.display = mode && mode.value === 'existing' ? '' : 'none';
}

function showMiError(msg, seatsFull) {
  const box = document.getElementById('miError');
  if (!box) return;
  box.style.display = 'block';
  box.innerHTML = escapeHtml(msg) + (seatsFull
    ? `<div style="margin-top:8px;"><button class="btn btn-primary" onclick="buyMobileSeatInfo()" style="padding:6px 14px;border-radius:8px;">اشتري مقعد</button></div>`
    : '');
}

function buyMobileSeatInfo() {
  alert('المقعد الإضافي للموبايل بـ 300 جنيه في السنة.\nاطلب كود مقعد من دعم ELOS، وفعّله من تطبيق الموبايل (حساب المالك ← الأعضاء ← اشتري مقعد).\nبعد التفعيل ارجع هنا واعمل الدعوة تاني.');
}

async function submitMobileInvite(employeeId) {
  const btn = document.getElementById('miSubmit');
  const box = document.getElementById('miError');
  if (box) box.style.display = 'none';
  const mode = (document.querySelector('input[name="miMode"]:checked') || {}).value || 'shadow';
  const body = {
    employeeId,
    role: document.getElementById('miRole').value,
    maxDiscountPercent: document.getElementById('miDiscount').value,
    mode,
    desktopUserId: mode === 'existing' ? document.getElementById('miUser').value : null,
  };
  if (mode === 'existing' && !body.desktopUserId) return showMiError('اختار اليوزر الموجود');
  btn.disabled = true;
  btn.textContent = '⏳ جاري الإنشاء...';
  try {
    const port = window.ELOS_PORT || 48572;
    const res = await fetch('http://127.0.0.1:' + port + '/mobile-link/invite', {
      method: 'POST', headers: mobileInviteHeaders(), body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!data.success) {
      btn.disabled = false;
      btn.textContent = 'إنشاء كود التفعيل';
      return showMiError(data.message || data.error || 'فشل إنشاء الدعوة', !!data.seatsFull);
    }
    await renderMobileInviteResult(employeeId, data);
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'إنشاء كود التفعيل';
    showMiError(e.message || String(e));
  }
}

let _miLast = null;
async function renderMobileInviteResult(employeeId, data) {
  _miLast = data;
  const body = document.getElementById('mobileInviteBody');
  if (!body) return;
  const until = data.expiresAt ? new Date(data.expiresAt).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : '';
  body.innerHTML = `
    <div style="text-align:center;">
      <div style="font-size:13px;color:var(--text-secondary,#666);">كود المحل · كود الدعوة</div>
      <div dir="ltr" style="font-size:30px;font-weight:800;letter-spacing:4px;margin:6px 0;">${escapeHtml(data.shopCode || '')} · ${escapeHtml(data.code)}</div>
      <div id="miQr" style="display:flex;justify-content:center;margin:8px 0;"></div>
      <div style="font-size:12px;color:var(--text-secondary,#666);">⏳ لمرة واحدة${until ? ` — صالح لحد ${until}` : ' — صالح 30 دقيقة'}. الموظف يفتح تطبيق ELOS ← «دخول كموظف».</div>
    </div>
    <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
      <button class="btn" onclick="copyMobileInvite()" style="padding:8px 14px;border-radius:8px;">📋 نسخ</button>
      <button class="btn btn-primary" onclick="whatsappMobileInvite(${employeeId})" style="padding:8px 14px;border-radius:8px;">💬 واتساب</button>
      <button class="btn" onclick="closeMobileInviteModal()" style="padding:8px 14px;border-radius:8px;">تم</button>
    </div>
    <div id="miCopied" style="display:none;text-align:center;font-size:12px;color:var(--success,#16a34a);">✅ اتنسخ</div>`;
  if (await ensureQrLib()) {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(data.qr);
      qr.make();
      document.getElementById('miQr').innerHTML = qr.createImgTag(5, 12);
    } catch (_) { /* الكود المكتوب كفاية */ }
  }
}

async function copyMobileInvite() {
  if (!_miLast) return;
  try {
    await navigator.clipboard.writeText(_miLast.whatsappText || `${_miLast.shopCode} · ${_miLast.code}`);
    const ok = document.getElementById('miCopied');
    if (ok) ok.style.display = 'block';
  } catch (_) { /* الكود ظاهر على الشاشة */ }
}

function whatsappMobileInvite(employeeId) {
  if (!_miLast) return;
  const emp = employees.find(e => e.id === employeeId) || {};
  let phone = '';
  try { phone = window.waFormatPhone ? (window.waFormatPhone(emp.phone || _miLast.employeePhone || '') || '') : String(emp.phone || '').replace(/\D/g, ''); } catch (_) { phone = ''; }
  const url = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(_miLast.whatsappText || '');
  if (window.authBridge && typeof window.authBridge.openExternal === 'function') window.authBridge.openExternal(url);
  else window.open(url, '_blank');
}

window.openMobileInviteModal = openMobileInviteModal;
window.closeMobileInviteModal = closeMobileInviteModal;
window.toggleMiUser = toggleMiUser;
window.submitMobileInvite = submitMobileInvite;
window.copyMobileInvite = copyMobileInvite;
window.whatsappMobileInvite = whatsappMobileInvite;
window.buyMobileSeatInfo = buyMobileSeatInfo;

