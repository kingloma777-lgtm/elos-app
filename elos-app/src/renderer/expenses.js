// ═══════════════════════════════════════════════════════════════
// 🧾 صفحة المصروفات — عرض موحّد (تشغيلية + رواتب + سحب شخصي)
//   تعتمد على راوتات الخزينة الموجودة: expenses-list, safe-transaction-add/-edit/-delete,
//   expense-categories, payment-wallets.
// ═══════════════════════════════════════════════════════════════
if (!window.escapeHtml) window.escapeHtml = (t) => { if (t == null) return ''; const d = document.createElement('div'); d.textContent = String(t); return d.innerHTML; };
const escapeHtml = window.escapeHtml;
// ملاحظة: لا نعرّف Logger هنا — shared.js يعرّفه عالمياً (var Logger)، وإعادة تعريفه بـconst تكسر الملف.

// الرقم الواحد لكل التطبيق — `fmtMoney` من shared.js. الصيغة المحلية
// القديمة كانت بتكتب « ج.م» ثابتة فما كانتش بتحترم عملة الإعدادات.
const fmt = (n) => fmtMoney(n, { abbrev: false });
const KIND_LABEL = { operating: 'تشغيلية', salary: 'رواتب', owner_withdrawal: 'سحب شخصي' };
// تعديل/حذف معاملات الخزينة للأدمن فقط (نفس قيد الباك إند) — نخفي الأزرار لغيرهم
const isAdmin = () => (window.currentUser && window.currentUser.role === 'admin');

let allRows = [];        // كل الصفوف المُحمّلة من السيرفر (قبل فلتر النوع)
let displayedRows = [];  // الصفوف الظاهرة حالياً (بعد فلتر النوع) — تُستخدم للتصدير
let categories = [];     // فئات المصروفات
let wallets = [];        // المحافظ النشطة
let categoryChart = null;
let summary = null;      // رد expenses-summary — مصدر الكروت والدوناتس
let searchTimer = null;

// ───────────────────────────── تهيئة ─────────────────────────────
(async function init() {
  setPeriod('month');               // يضبط التواريخ ويحمّل
  await loadCategories();
  await loadWallets();
  await loadExpenses();
  checkDueRecurring();              // تنبيه المصروفات المتكررة المستحقة
})();

function fmtDate(iso) { return (iso || '').split('T')[0].split(' ')[0]; }

// ───────────────────────────── الفترة/الفلاتر ─────────────────────────────
function setPeriod(period) {
  const today = new Date();
  const from = document.getElementById('fromDate');
  const to = document.getElementById('toDate');
  // لازم تاريخ محلي: UTC بيعتبر أول ساعات يوم القاهرة جزءاً من اليوم السابق.
  const iso = (d) => localDateStr(d);

  if (period === 'today') { from.value = iso(today); to.value = iso(today); }
  else if (period === 'month') { from.value = iso(new Date(today.getFullYear(), today.getMonth(), 1)); to.value = iso(today); }
  else { from.value = ''; to.value = ''; }

  document.querySelectorAll('.quick-btns button').forEach(b => b.classList.toggle('active', b.dataset.period === period));
  if (allRows.length || period) loadExpenses();
}

// لو الصفحة فضلت مفتوحة بعد منتصف الليل، فترة «اليوم/الشهر» لازم تتحرك
// تلقائياً لليوم الجديد. الفلاتر اليدوية لا نلمسها لأن onFilterChange
// يشيل حالة الزر النشط.
function syncRollingPeriodDates() {
  const period = document.querySelector('.quick-btns button.active')?.dataset.period;
  if (period !== 'today' && period !== 'month') return;

  const today = new Date();
  const todayIso = localDateStr(today);
  document.getElementById('toDate').value = todayIso;
  document.getElementById('fromDate').value = period === 'today'
    ? todayIso
    : localDateStr(new Date(today.getFullYear(), today.getMonth(), 1));
}

function onFilterChange() {
  // تغيير يدوي للتواريخ يلغي تحديد الزر السريع
  document.querySelectorAll('.quick-btns button').forEach(b => b.classList.remove('active'));
  loadExpenses();
}

function debouncedSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadExpenses, 350);
}

// ───────────────────────────── تحميل البيانات ─────────────────────────────
async function loadExpenses() {
  try {
    syncRollingPeriodDates();
    const params = new URLSearchParams();
    const from = document.getElementById('fromDate').value;
    const to = document.getElementById('toDate').value;
    const cat = document.getElementById('filterCategory').value;
    const search = document.getElementById('searchInput').value.trim();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (cat) params.set('category', cat);
    if (search) params.set('search', search);

    // الجدول والملخص على **نفس** الباراميترات — بما فيها `kind` اللي
    // كان فلتر كلاينت. من غير كده الكروت بتوصف فترة والجدول فترة تانية.
    const kind = document.getElementById('filterKind').value;
    if (kind) params.set('kind', kind);

    const [listRes, sumRes] = await Promise.all([
      fetch('elos-db://expenses-list?' + params.toString()),
      fetch('elos-db://expenses-summary?' + params.toString())
    ]);
    if (!listRes.ok) throw new Error(await listRes.text());
    allRows = await listRes.json();
    summary = sumRes.ok ? await sumRes.json() : null;
    displayedRows = allRows;
    renderTable(allRows);
    renderSummary();
    renderChart();
  } catch (err) {
    Logger.error('loadExpenses failed:', err);
    showToast('خطأ في تحميل المصروفات', 'error');
  }
}

// فلتر النوع بقى server-side زي باقي الفلاتر — كان الوحيد اللي
// بيتعمل في المتصفح، فالكروت كانت بتفضل على «كل الأنواع» بينما الجدول
// مفلتر. دلوقتي الاتنين على نفس الطلب.
function applyClientFilter() { loadExpenses(); }

// ───────────────────────────── العرض ─────────────────────────────
function renderTable(rows) {
  const tbody = document.getElementById('expensesRows');
  const empty = document.getElementById('emptyState');
  if (!rows.length) { tbody.innerHTML = ''; empty.style.display = 'block'; return; }
  empty.style.display = 'none';

  tbody.innerHTML = rows.map(r => {
    const wallet = r.wallet_type === 'cash' || !r.wallet_type ? 'نقدي' : escapeHtml(r.wallet_type);
    const actions = (r.editable && isAdmin())
      ? `<div class="row-actions">
           <button class="icon-btn" title="تعديل" onclick="editExpense(${r.id})">✏️</button>
           <button class="icon-btn danger" title="حذف" onclick="deleteExpense(${r.id})">🗑️</button>
         </div>`
      : `<span class="locked-note">${r.kind === 'salary' ? '🔒 من الرواتب' : (r.editable ? '—' : '🔒 آلي')}</span>`;
    return `<tr>
      <td>${fmtDate(r.created_at)}</td>
      <td>${escapeHtml(r.category || '-')}</td>
      <td><span class="tag ${r.kind}">${KIND_LABEL[r.kind] || r.kind}</span></td>
      <td>${escapeHtml(r.description || '-')}</td>
      <td class="amount">${fmt(r.amount)}</td>
      <td>${wallet}</td>
      <td>${escapeHtml(r.created_by || '-')}</td>
      <td>${actions}</td>
    </tr>`;
  }).join('');
}

function renderSummary() {
  const t = summary || { total: 0, operating: 0, salary: 0, owner: 0, count: 0 };
  document.getElementById('sumTotal').textContent = fmt(t.total);
  document.getElementById('sumOperating').textContent = fmt(t.operating);
  document.getElementById('sumSalary').textContent = fmt(t.salary);
  document.getElementById('sumOwner').textContent = fmt(t.owner);
  document.getElementById('sumCount').textContent = t.count;

  // ⚠️ سقف الجدول 5000 صف **معلَن**: لو الملخص بيقول أكتر من اللي
  // اتحمّل، الفرق يتقال بدل ما يتبلع (الكروت صح لأنها من السيرفر).
  const sub = document.getElementById('expensesSubtitle');
  if (sub) {
    const shown = allRows.length;
    sub.textContent = shown < (t.count || 0)
      ? `${t.count} قيد · معروض أول ${shown} (سقف الجدول)`
      : `${t.count} قيد · إجمالي ${fmt(t.total)}`;
  }
}

function renderChart() {
  // التوزيع من `expenses-summary.by_category` — كان بيتجمّع في المتصفح
  // من الصفوف المحمّلة، فالدوناتس كان بيوصف أول 5000 صف مش الفترة.
  const rows = (summary && summary.by_category) || [];
  const labels = rows.map(r => r.category);
  const data = rows.map(r => r.total);
  const colors = ['#38bdf8', '#22c55e', '#eab308', '#f97316', '#a855f7', '#ec4899', '#ef4444', '#14b8a6', '#6366f1', '#84cc16'];

  const ctx = document.getElementById('categoryChart');
  if (categoryChart) categoryChart.destroy();
  if (!labels.length) { return; }
  categoryChart = new Chart(ctx, {
    type: 'doughnut',
    data: { labels, datasets: [{ data, backgroundColor: labels.map((_, i) => colors[i % colors.length]), borderWidth: 0 }] },
    options: { plugins: { legend: { position: 'bottom', labels: { color: getComputedStyle(document.body).color, font: { family: 'Cairo' } } } } }
  });
}

// ───────────────────────────── الفئات ─────────────────────────────
async function loadCategories() {
  try {
    const res = await fetch('elos-db://expense-categories');
    if (!res.ok) throw new Error(await res.text());
    categories = await res.json();
  } catch (err) { Logger.error('loadCategories failed:', err); categories = []; }

  // فلتر الفئة
  const filterSel = document.getElementById('filterCategory');
  filterSel.innerHTML = '<option value="">كل الفئات</option>' +
    categories.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('');

  // مودال الإضافة
  const modalSel = document.getElementById('expenseCategory');
  modalSel.innerHTML = categories.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('');
}

async function loadWallets() {
  try {
    const res = await fetch('elos-db://payment-wallets?active_only=true');
    wallets = res.ok ? await res.json() : [];
  } catch { wallets = []; }
  const typeLabel = { cash: 'نقدي', mobile_wallet: 'محفظة', bank: 'بنك' };
  const sel = document.getElementById('expenseWallet');
  sel.innerHTML = '<option value="cash">نقدي (الخزينة)</option>' +
    wallets.filter(w => w.type !== 'cash').map(w => `<option value="${w.id}">${escapeHtml(w.name)} (${typeLabel[w.type] || w.type})</option>`).join('');
}

// ───────────────────────────── 👤 الرواتب والسلف من المصروفات ─────────────────────────────
// فئة نوعها «رواتب» → اختيار الموظف ونوع الصرف. الحفظ بيمرّ على راوتات الموظفين
// نفسها (employee-salary-add + employee-salary-pay / employee-advance-add) اللي
// بتكتب قيد الخزنة بنفسها — فالصرف بيظهر في ملف الموظف ومابيتحسبش مرتين.
let employeesBasic = [];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

async function loadEmployeesBasic() {
  try {
    const res = await fetch('elos-db://employees-basic');
    employeesBasic = res.ok ? await res.json() : [];
  } catch { employeesBasic = []; }
  const sel = document.getElementById('expenseEmployee');
  if (sel) sel.innerHTML = employeesBasic.length
    ? employeesBasic.map(e => `<option value="${e.id}">${escapeHtml(e.name)}${e.pay_cycle === 'weekly' ? ' (أسبوعي)' : ''}</option>`).join('')
    : '<option value="">— مفيش موظفين نشطين —</option>';
  // الموظف الأول ممكن يكون أسبوعي → الشهر/الأسبوع يتظبط
  try { if (document.getElementById('employeeGroup')?.style.display !== 'none') onExpenseSalaryModeChanged(); } catch (e) {}
}

function ensureSalaryMonthOptions() {
  const m = document.getElementById('expenseSalaryMonth');
  if (m && !m.options.length) m.innerHTML = AR_MONTHS.map((n, i) => `<option value="${String(i + 1).padStart(2, '0')}">${n}</option>`).join('');
}

function expenseCategoryKind() {
  const name = document.getElementById('expenseCategory')?.value;
  return (categories.find(c => c.name === name) || {}).kind || 'operating';
}

function expenseSalaryMode() {
  return document.querySelector('input[name="expenseSalaryMode"]:checked')?.value || 'salary';
}

function onExpenseCategoryChanged() {
  const isEdit = !!document.getElementById('expenseId').value;
  const grp = document.getElementById('employeeGroup');
  if (!grp) return;
  const show = !isEdit && expenseCategoryKind() === 'salary';
  grp.style.display = show ? '' : 'none';
  if (show) {
    if (!employeesBasic.length) loadEmployeesBasic();
    ensureSalaryMonthOptions(); // متزامن — قبل ما نحط الشهر الحالي
    const now = new Date();
    const m = document.getElementById('expenseSalaryMonth');
    if (m) m.value = String(now.getMonth() + 1).padStart(2, '0');
    const y = document.getElementById('expenseSalaryYear');
    if (y && !y.value) y.value = now.getFullYear();
    onExpenseSalaryModeChanged();
  }
}

// 📅 الموظف المختار أسبوعي؟ (employees-basic بيرجّع pay_cycle)
function expenseEmployeeIsWeekly() {
  const empId = Number(document.getElementById('expenseEmployee')?.value);
  const emp = employeesBasic.find(e => e.id === empId);
  return !!emp && emp.pay_cycle === 'weekly' && !!window.ElosPayWeek;
}

// آخر 8 أسابيع خلصت + الأسبوع الجاري — الافتراضي آخر أسبوع خلص
function ensureSalaryWeekOptions() {
  const sel = document.getElementById('expenseSalaryWeek');
  const W = window.ElosPayWeek;
  if (!sel || !W) return;
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const ws = W.weekStart ? W.weekStart() : 6;
  const cur = W.weekOf(today, ws);
  const opts = [];
  for (let i = 0; i >= -8; i--) {
    const w = W.shiftWeek(cur.start, i, ws);
    opts.push(`<option value="${w.start}"${i === -1 ? ' selected' : ''}>${escapeHtml(W.label(w.start, w.end))}${i === 0 ? ' (لسه ماخلصش)' : ''}</option>`);
  }
  sel.innerHTML = opts.join('');
}

function onExpenseSalaryModeChanged() {
  const adv = expenseSalaryMode() === 'advance';
  const weekly = !adv && expenseEmployeeIsWeekly();
  document.getElementById('expenseSalaryPeriod').style.display = (adv || weekly) ? 'none' : '';
  const wg = document.getElementById('expenseSalaryWeekGroup');
  if (wg) wg.style.display = weekly ? '' : 'none';
  if (weekly) ensureSalaryWeekOptions();
  document.getElementById('expenseSalaryHint').textContent = adv
    ? 'السلفة بتتسجّل على الموظف وبتتخصم من راتبه لما يتصرف — لو راتب الشهر متستنفد، التجاوز من صفحة الموظفين ببيانات المدير.'
    : weekly
      ? 'الموظف ده راتبه أسبوعي — الراتب بيتسجّل في ملفه كراتب الأسبوع المختار وبيتعلّم «مصروف».'
      : 'الراتب بيتسجّل في ملف الموظف كراتب الشهر ده وبيتعلّم «مصروف» — السلف المعلّقة بتتخصم من صفحة الموظفين.';
}

// المحفظة المختارة بصيغة اللي راوتات الموظفين بتفهمها
function expenseWalletPayload() {
  const walletVal = document.getElementById('expenseWallet').value;
  if (walletVal === 'cash') return { payment_method: 'cash', wallet_type: 'cash', wallet_id: null };
  const w = wallets.find(x => String(x.id) === String(walletVal));
  const type = w ? w.type : 'mobile_wallet';
  return { payment_method: type, wallet_type: type, wallet_id: Number(walletVal) };
}

async function saveEmployeeSalaryExpense(amount, description) {
  const empId = Number(document.getElementById('expenseEmployee').value);
  if (!empId) { showToast('اختار الموظف الأول', 'error'); return false; }
  const emp = employeesBasic.find(e => e.id === empId) || {};
  const wallet = expenseWalletPayload();
  const hdr = { method: 'POST', headers: { 'content-type': 'application/json' } };

  if (expenseSalaryMode() === 'advance') {
    const res = await fetch('elos-db://employee-advance-add', { ...hdr, body: JSON.stringify({
      employee_id: empId, amount, installments_count: 1, installment_amount: amount,
      reason: description || 'سلفة من المصروفات', status: 'active', ...wallet
    }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || 'فشل صرف السلفة');
    showToast(`🤝 اتصرفت سلفة ${fmt(amount)} لـ ${emp.name || 'الموظف'}`, 'success');
    return true;
  }

  const month = document.getElementById('expenseSalaryMonth').value;
  const year = Number(document.getElementById('expenseSalaryYear').value) || new Date().getFullYear();
  // 📅 الموظف الأسبوعي: الراتب لأسبوع (السيرفر بيرفض الشهر لموظف أسبوعي)
  const weekStart = expenseEmployeeIsWeekly() ? document.getElementById('expenseSalaryWeek')?.value : '';
  const W = window.ElosPayWeek;
  const weekText = weekStart && W ? 'أسبوع ' + W.label(weekStart, W.addDays(weekStart, 6)) : '';
  const periodText = weekText || `${AR_MONTHS[Number(month) - 1]} ${year}`;
  const payload = {
    employee_id: empId, month, year, base_salary: amount, net_salary: amount,
    notes: description || 'صرف من صفحة المصروفات', status: 'pending'
  };
  if (weekStart) { payload.period_type = 'week'; payload.period_start = weekStart; }
  let res = await fetch('elos-db://employee-salary-add', { ...hdr, body: JSON.stringify(payload) });
  let data = await res.json().catch(() => ({}));
  if (res.status === 409 && data.needs_confirm) {
    // 🔁 تحويل شهري↔أسبوعي: نفس الأيام ممكن تتدفع مرتين — تأكيد صريح
    const ok = await showConfirm(data.error, 'أيوه، سجّله', 'إلغاء', 'warning');
    if (!ok) return false;
    res = await fetch('elos-db://employee-salary-add', { ...hdr, body: JSON.stringify({ ...payload, confirm_period_overlap: true }) });
    data = await res.json().catch(() => ({}));
  }
  if (res.status === 409) {
    throw new Error(weekText
      ? (data.error || `فيه راتب متسجل للموظف ده عن ${periodText} — اصرفه من صفحة الموظفين أو اختار أسبوع تاني`)
      : `فيه راتب متسجل للموظف ده عن ${AR_MONTHS[Number(month) - 1]} ${year} — اصرفه من صفحة الموظفين أو اختار شهر تاني`);
  }
  if (!res.ok || data.ok === false) throw new Error(data.error || 'فشل تسجيل الراتب');
  const salaryId = data.id || data.salary_id || data.lastInsertRowid;
  if (!salaryId) throw new Error('اتسجل الراتب بس مفيش رقم ليه — اصرفه من صفحة الموظفين');
  res = await fetch(`elos-db://employee-salary-pay/${salaryId}`, { ...hdr, body: JSON.stringify(wallet) });
  data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || 'اتسجل الراتب بس فشل الصرف — اصرفه من صفحة الموظفين');
  showToast(`💵 اتصرف راتب ${weekText || AR_MONTHS[Number(month) - 1]} لـ ${emp.name || 'الموظف'}: ${fmt(amount)}`, 'success');
  return true;
}

// ───────────────────────────── إضافة/تعديل ─────────────────────────────
function openExpenseModal() {
  document.getElementById('expenseModalTitle').textContent = '➕ إضافة مصروف';
  document.getElementById('expenseId').value = '';
  document.getElementById('expenseAmount').value = '';
  document.getElementById('expenseDescription').value = '';
  if (categories.length) document.getElementById('expenseCategory').value = categories[0].name;
  document.getElementById('expenseWallet').value = 'cash';
  document.getElementById('walletGroup').style.display = '';
  const salaryRadio = document.querySelector('input[name="expenseSalaryMode"][value="salary"]');
  if (salaryRadio) salaryRadio.checked = true;
  onExpenseCategoryChanged();
  document.getElementById('expenseModal').classList.add('show');
  setTimeout(() => document.getElementById('expenseAmount').focus(), 50);
}

function editExpense(id) {
  const r = allRows.find(x => x.id === id);
  if (!r) return;
  if (!r.editable) { showToast('هذا القيد غير قابل للتعديل من هنا', 'error'); return; }
  document.getElementById('expenseModalTitle').textContent = '✏️ تعديل مصروف';
  document.getElementById('expenseId').value = r.id;
  document.getElementById('expenseAmount').value = r.amount;
  document.getElementById('expenseDescription').value = r.description || '';
  // قد تكون الفئة قديمة غير موجودة بالقائمة → نضيفها مؤقتاً
  const sel = document.getElementById('expenseCategory');
  if (r.category && !categories.some(c => c.name === r.category)) {
    sel.insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(r.category)}">${escapeHtml(r.category)}</option>`);
  }
  sel.value = r.category || '';
  document.getElementById('walletGroup').style.display = 'none'; // التعديل لا يغيّر المحفظة
  const empGrp = document.getElementById('employeeGroup');
  if (empGrp) empGrp.style.display = 'none'; // التعديل مالوش علاقة بملف الموظف
  document.getElementById('expenseModal').classList.add('show');
}

function closeExpenseModal() { document.getElementById('expenseModal').classList.remove('show'); }

async function saveExpense() {
  const id = document.getElementById('expenseId').value;
  const amount = Number(document.getElementById('expenseAmount').value || 0);
  const category = document.getElementById('expenseCategory').value;
  const description = document.getElementById('expenseDescription').value.trim();

  if (amount <= 0) { showToast('الرجاء إدخال مبلغ صحيح', 'error'); return; }

  try {
    if (id) {
      // تعديل
      const res = await fetch('elos-db://safe-transaction-edit', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: Number(id), amount, category, description })
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'فشل التعديل');
      showToast('✅ تم تعديل المصروف', 'success');
    } else if (expenseCategoryKind() === 'salary') {
      // 👤 راتب/سلفة → راوتات الموظفين (بتكتب قيد الخزنة بنفسها)
      if (!(await saveEmployeeSalaryExpense(amount, description))) return;
    } else {
      // إضافة
      const walletVal = document.getElementById('expenseWallet').value;
      // المصروف التشغيلي يُخصم من الربح (affects_profit=1)؛ السحب الشخصي يمسّ رأس المال لا الربح.
      const catKind = (categories.find(c => c.name === category) || {}).kind || 'operating';
      const isOwner = catKind === 'owner_withdrawal';
      const body = {
        type: 'expense', amount, category,
        description: description || `مصروف - ${category}`,
        payment_method: 'cash',
        affects_profit: isOwner ? 0 : 1,
        affects_capital: isOwner ? 1 : 0
      };
      if (walletVal === 'cash') { body.wallet_type = 'cash'; }
      else { body.wallet_id = Number(walletVal); }

      let res = await fetch('elos-db://safe-transaction-add', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.duplicate) {
          const proceed = await showConfirm('⚠️ تم اكتشاف مصروف مشابه خلال آخر 5 دقائق. الاستمرار؟', 'استمرار', 'إلغاء', 'warning');
          if (!proceed) return;
          body.skip_duplicate_check = true;
          res = await fetch('elos-db://safe-transaction-add', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
          });
          if (!res.ok) throw new Error(await res.text());
        } else {
          throw new Error((data && data.error) || 'فشل إضافة المصروف');
        }
      }
      showToast(`✅ تم تسجيل مصروف ${fmt(amount)}`, 'success');
    }
    closeExpenseModal();
    if (window.notifyWalletsChanged) notifyWalletsChanged();
    await loadExpenses();
  } catch (err) {
    Logger.error('saveExpense failed:', err);
    showToast('❌ ' + (err.message || 'خطأ في الحفظ'), 'error');
  }
}

async function deleteExpense(id) {
  const r = allRows.find(x => x.id === id);
  if (!r || !r.editable) { showToast('هذا القيد غير قابل للحذف من هنا', 'error'); return; }
  const ok = await showConfirm(`حذف مصروف "${escapeHtml(r.category || '')}" بمبلغ ${fmt(r.amount)}؟`, 'حذف', 'إلغاء', 'danger');
  if (!ok) return;
  try {
    const res = await fetch('elos-db://safe-transaction-delete', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id })
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'فشل الحذف');
    showToast('✅ تم حذف المصروف', 'success');
    if (window.notifyWalletsChanged) notifyWalletsChanged();
    await loadExpenses();
  } catch (err) {
    Logger.error('deleteExpense failed:', err);
    showToast('❌ ' + (err.message || 'خطأ في الحذف'), 'error');
  }
}

// ───────────────────────────── إدارة الفئات ─────────────────────────────
async function openCategoriesModal() {
  await renderCategoriesList();
  document.getElementById('categoriesModal').classList.add('show');
}
function closeCategoriesModal() { document.getElementById('categoriesModal').classList.remove('show'); }

async function renderCategoriesList() {
  // نجلب كل الفئات (بما فيها المعطّلة) للإدارة
  let all = [];
  try { const res = await fetch('elos-db://expense-categories?all=1'); all = res.ok ? await res.json() : []; } catch {}
  const list = document.getElementById('categoriesList');
  list.innerHTML = all.map(c => `
    <div class="cat-row ${c.is_active ? '' : 'inactive'}">
      <div class="name"><span class="tag ${c.kind}">${KIND_LABEL[c.kind] || c.kind}</span> ${escapeHtml(c.name)}</div>
      <button class="icon-btn" onclick="toggleCategory(${c.id})">${c.is_active ? 'تعطيل' : 'تفعيل'}</button>
    </div>`).join('') || '<div class="empty">لا توجد فئات</div>';
}

async function addCategory() {
  const name = document.getElementById('newCategoryName').value.trim();
  const kind = document.getElementById('newCategoryKind').value;
  if (!name) { showToast('اكتب اسم الفئة', 'error'); return; }
  try {
    const res = await fetch('elos-db://expense-category-add', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, kind })
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'فشل الإضافة');
    document.getElementById('newCategoryName').value = '';
    showToast('✅ تمت إضافة الفئة', 'success');
    await renderCategoriesList();
    await loadCategories();
  } catch (err) { showToast('❌ ' + err.message, 'error'); }
}

async function toggleCategory(id) {
  try {
    const res = await fetch('elos-db://expense-category-toggle', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id })
    });
    if (!res.ok) throw new Error(await res.text());
    await renderCategoriesList();
    await loadCategories();
  } catch (err) { showToast('❌ خطأ في تحديث الفئة', 'error'); }
}

// ───────────────────────────── التصدير (Excel / PDF) ─────────────────────────────
function getExportRows() {
  return displayedRows.map(r => ({
    'التاريخ': fmtDate(r.created_at),
    'الفئة': r.category || '-',
    'النوع': KIND_LABEL[r.kind] || r.kind,
    'الوصف': r.description || '-',
    'المبلغ': Number(r.amount || 0),
    'المحفظة': (r.wallet_type === 'cash' || !r.wallet_type) ? 'نقدي' : r.wallet_type,
    'بواسطة': r.created_by || '-'
  }));
}

function exportExcel() {
  const data = getExportRows();
  if (!data.length) { showToast('لا توجد بيانات للتصدير', 'warning'); return; }
  if (typeof XLSX === 'undefined') { showToast('مكتبة Excel غير متاحة', 'error'); return; }
  try {
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'المصروفات');
    const from = document.getElementById('fromDate').value || 'الكل';
    const to = document.getElementById('toDate').value || '';
    XLSX.writeFile(wb, `المصروفات_${from}_${to}.xlsx`);
    showToast('✅ تم تصدير Excel', 'success');
  } catch (err) { Logger.error('exportExcel failed:', err); showToast('❌ خطأ في تصدير Excel', 'error'); }
}

function exportPDF() {
  const data = getExportRows();
  if (!data.length) { showToast('لا توجد بيانات للتصدير', 'warning'); return; }
  if (typeof html2pdf === 'undefined') { showToast('مكتبة PDF غير متاحة', 'error'); return; }
  const from = document.getElementById('fromDate').value || 'الكل';
  const to = document.getElementById('toDate').value || '';
  const total = data.reduce((s, r) => s + Number(r['المبلغ'] || 0), 0);
  const rowsHtml = data.map(r => `<tr>
    <td>${escapeHtml(r['التاريخ'])}</td><td>${escapeHtml(r['الفئة'])}</td><td>${escapeHtml(r['النوع'])}</td>
    <td>${escapeHtml(r['الوصف'])}</td><td style="text-align:left;">${fmt(r['المبلغ'])}</td><td>${escapeHtml(r['المحفظة'])}</td>
  </tr>`).join('');
  const el = document.createElement('div');
  el.dir = 'rtl';
  el.style.cssText = 'font-family:Cairo,Arial,sans-serif; padding:18px; color:#111;';
  el.innerHTML = `
    <h2 style="margin:0 0 4px;">تقرير المصروفات</h2>
    <div style="color:#666; font-size:13px; margin-bottom:12px;">الفترة: ${escapeHtml(from)} — ${escapeHtml(to || 'حتى الآن')}</div>
    <table style="width:100%; border-collapse:collapse; font-size:13px;">
      <thead><tr style="background:#f1f1f1;">
        <th style="border:1px solid #ddd; padding:6px;">التاريخ</th><th style="border:1px solid #ddd; padding:6px;">الفئة</th>
        <th style="border:1px solid #ddd; padding:6px;">النوع</th><th style="border:1px solid #ddd; padding:6px;">الوصف</th>
        <th style="border:1px solid #ddd; padding:6px;">المبلغ</th><th style="border:1px solid #ddd; padding:6px;">المحفظة</th>
      </tr></thead>
      <tbody>${rowsHtml.replace(/<td/g, '<td style="border:1px solid #ddd; padding:6px;"')}</tbody>
      <tfoot><tr style="font-weight:700; background:#fafafa;">
        <td colspan="4" style="border:1px solid #ddd; padding:6px;">الإجمالي</td>
        <td colspan="2" style="border:1px solid #ddd; padding:6px;">${fmt(total)}</td>
      </tr></tfoot>
    </table>`;
  html2pdf().set({ margin: 8, filename: `المصروفات_${from}_${to}.pdf`, html2canvas: { scale: 2 }, jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' } }).from(el).save();
  showToast('📄 جارٍ إنشاء PDF...', 'info');
}

// ───────────────────────────── المصروفات المتكررة ─────────────────────────────
async function checkDueRecurring() {
  try {
    const res = await fetch('elos-db://expense-recurring');
    if (!res.ok) return;
    const list = await res.json();
    const due = list.filter(r => r.is_due);
    const banner = document.getElementById('dueBanner');
    if (due.length) {
      document.getElementById('dueBannerText').textContent = `🔔 عندك ${due.length} مصروف متكرر مستحق هذا الشهر`;
      banner.style.display = 'flex';
    } else {
      banner.style.display = 'none';
    }
  } catch (err) { Logger.error('checkDueRecurring failed:', err); }
}

async function openRecurringModal() {
  // ملء قائمة الفئات في نموذج الإضافة
  const sel = document.getElementById('recCategory');
  sel.innerHTML = categories.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('');
  await renderRecurringList();
  document.getElementById('recurringModal').classList.add('show');
}
function closeRecurringModal() { document.getElementById('recurringModal').classList.remove('show'); }

async function renderRecurringList() {
  let list = [];
  try { const res = await fetch('elos-db://expense-recurring'); list = res.ok ? await res.json() : []; } catch {}
  const el = document.getElementById('recurringList');
  if (!list.length) { el.innerHTML = '<div class="empty">لا توجد مصروفات متكررة بعد</div>'; return; }
  el.innerHTML = list.map(r => `
    <div class="rec-row ${r.is_recurring ? '' : 'inactive'}">
      <div class="rec-info">
        <div>${escapeHtml(r.name)} ${r.is_due ? '<span class="badge-due">مستحق</span>' : ''}</div>
        <div class="rec-meta">${escapeHtml(r.category || '-')} • ${fmt(r.amount || 0)} • يوم ${r.day_of_month || '—'}${r.last_generated_month ? ' • آخر توليد: ' + r.last_generated_month : ''}</div>
      </div>
      <div class="rec-actions">
        ${r.is_due ? `<button class="icon-btn" style="color:var(--success);" onclick="generateRecurring(${r.id})">✅ تسجيل</button>` : ''}
        <button class="icon-btn" onclick="toggleRecurring(${r.id}, ${r.is_recurring ? 0 : 1}, ${r.day_of_month || 'null'})">${r.is_recurring ? 'إيقاف' : 'تفعيل'}</button>
        <button class="icon-btn danger" onclick="deleteRecurring(${r.id})">🗑️</button>
      </div>
    </div>`).join('');
}

async function addRecurring() {
  const name = document.getElementById('recName').value.trim();
  const amount = Number(document.getElementById('recAmount').value || 0);
  const category = document.getElementById('recCategory').value;
  const day = parseInt(document.getElementById('recDay').value || 0);
  if (!name) { showToast('اكتب اسم المصروف', 'error'); return; }
  if (amount <= 0) { showToast('أدخل مبلغاً صحيحاً', 'error'); return; }
  if (!(day >= 1 && day <= 31)) { showToast('يوم الشهر بين 1 و 31', 'error'); return; }
  try {
    const res = await fetch('elos-db://safe-transaction-templates', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, type: 'expense', amount, category, description: name, is_recurring: 1, day_of_month: day })
    });
    if (!res.ok) throw new Error(await res.text());
    document.getElementById('recName').value = '';
    document.getElementById('recAmount').value = '';
    document.getElementById('recDay').value = '';
    showToast('✅ تمت إضافة المصروف المتكرر', 'success');
    await renderRecurringList();
    checkDueRecurring();
  } catch (err) { Logger.error('addRecurring failed:', err); showToast('❌ خطأ في الإضافة', 'error'); }
}

async function generateRecurring(id) {
  const ok = await showConfirm('تسجيل هذا المصروف المتكرر لهذا الشهر؟', 'تسجيل', 'إلغاء', 'primary');
  if (!ok) return;
  try {
    const res = await fetch('elos-db://expense-recurring-generate', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id })
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'فشل التسجيل');
    showToast('✅ تم تسجيل المصروف', 'success');
    await renderRecurringList();
    checkDueRecurring();
    await loadExpenses();
  } catch (err) { Logger.error('generateRecurring failed:', err); showToast('❌ ' + (err.message || 'خطأ'), 'error'); }
}

async function toggleRecurring(id, isRecurring, dayOfMonth) {
  try {
    const res = await fetch('elos-db://expense-recurring-update', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, is_recurring: isRecurring, day_of_month: dayOfMonth })
    });
    if (!res.ok) throw new Error(await res.text());
    await renderRecurringList();
    checkDueRecurring();
  } catch (err) { showToast('❌ خطأ في التحديث', 'error'); }
}

async function deleteRecurring(id) {
  const ok = await showConfirm('حذف هذا المصروف المتكرر؟', 'حذف', 'إلغاء', 'danger');
  if (!ok) return;
  try {
    const res = await fetch(`elos-db://safe-transaction-templates/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(await res.text());
    showToast('✅ تم الحذف', 'success');
    await renderRecurringList();
    checkDueRecurring();
  } catch (err) { showToast('❌ خطأ في الحذف', 'error'); }
}

// ───────────────────────────── تنقّل ─────────────────────────────
function goToEmployees() {
  if (window.parent && window.parent.router) window.parent.router.navigate('employees');
  else showToast('افتح صفحة الموظفين من القائمة', 'info');
}

// كشف الجاهزية لوضع الـSPA
try { window.parent.postMessage({ type: 'page-ready', page: 'expenses' }, '*'); } catch (e) {}

