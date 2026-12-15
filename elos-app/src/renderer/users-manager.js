// ═══════════════════════════════════════════════════════════════
// 🔐 ELOS USER MANAGEMENT SYSTEM v2.1
// نظام إدارة المستخدمين والصلاحيات المتقدم
// ═══════════════════════════════════════════════════════════════

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const fmt = window.fmt;
const escapeHtml = window.escapeHtml;

let allUsers = [];
let activities = [];
let sessions = [];
let currentTab = 'users';

function refreshUserIcons(container = document.body) {
  if (window.LucideInit) window.LucideInit.autoReplaceEmojis(container);
}

// ═══════════════════════════════════════════════════════════════
// 🔑 إضافة يوزر جديد لقائمة المستخدمين الأخيرين في شاشة اللوجن
// ═══════════════════════════════════════════════════════════════
function addUserToRecentList(username) {
  if (!username) return;

  try {
    // جلب القائمة الحالية
    let recentUsers = [];
    const stored = localStorage.getItem('elos_recent_users');
    if (stored) {
      recentUsers = JSON.parse(stored);
      if (!Array.isArray(recentUsers)) recentUsers = [];
    }

    // إضافة اليوزر الجديد في البداية (إذا مش موجود)
    if (!recentUsers.includes(username)) {
      recentUsers.unshift(username);
      // الحفاظ على 5 يوزرز فقط
      recentUsers = recentUsers.slice(0, 5);
      localStorage.setItem('elos_recent_users', JSON.stringify(recentUsers));
      Logger.info('[Users] ✅ Added user to recent list:', username);
    }
  } catch (error) {
    Logger.error('[Users] Error adding user to recent list:', error);
  }
}

// ═══════════════════════════════════════════════════════════════
// 📊 LOAD DATA
// ═══════════════════════════════════════════════════════════════
async function loadUsers() {
  try {
    const response = await fetch('elos-db://users');
    if (!response.ok) throw new Error(await response.text());
    allUsers = await response.json();
    
    updateStats();
    renderUsers();
    populateUserSelects();
    
    Logger.log('✅ Users loaded:', allUsers.length);
  } catch (error) {
    Logger.error('❌ Error loading users:', error);
    showToast('خطأ في تحميل المستخدمين', 'error');
  }
}

// الفلاتر بقت بتتبعت للسيرفر — كانت بتتطبّق على آخر 100 صف محمّلين بس،
// وفلتر المستخدم كان مكسور أصلاً (`user_id` ماكانش بيترجع من الراوت).
let activityTotal = 0;
async function loadActivity() {
  const el = (id) => document.getElementById(id)?.value || '';
  const p = new URLSearchParams();
  if (el('filterActivityUser')) p.set('user_id', el('filterActivityUser'));
  if (el('filterActivityType')) p.set('action', el('filterActivityType'));
  if (el('filterActivityFrom')) p.set('from', el('filterActivityFrom'));
  if (el('filterActivityTo')) p.set('to', el('filterActivityTo'));
  p.set('limit', '100');

  try {
    const response = await fetch('elos-db://audit-log?' + p.toString());
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json();
    // الرد بقى `{rows,total,...}` — الشكل القديم (مصفوفة) مدعوم عشان أي مسار تاني
    activities = Array.isArray(data) ? data : (data.rows || []);
    activityTotal = Array.isArray(data) ? activities.length : (data.total || 0);
    renderActivity();
  } catch (error) {
    Logger.error('Error loading activity:', error);
    activities = [];
    activityTotal = 0;
    renderActivity();
  }
}

// ⚠️ كان بيخمّن «الجلسات النشطة» من `last_login` جوه آخر 5 دقايق — يعني اللي
//    قفل البرنامج من دقيقتين «متصل»، واللي شغال بقاله 3 ساعات «مش متصل».
//    والسيرفر عنده `GET /sessions` بالجلسات **الفعلية** من `activeSessions`
//    وماكانش حد بيستخدمه.
async function loadSessions() {
  try {
    const response = await fetch('elos-db://sessions');
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json();
    sessions = data.sessions || [];
  } catch (error) {
    Logger.error('Error loading sessions:', error);
    sessions = [];
    showToast('تعذّر جلب الجلسات النشطة', 'error');
  }
  renderSessions();
  updateStats();   // «متصل الآن» بيتغذى من نفس المصدر
}

// ═══════════════════════════════════════════════════════════════
// 📈 STATISTICS
// ═══════════════════════════════════════════════════════════════
function updateStats() {
  const total = allUsers.length;
  const active = allUsers.filter(u => u.is_active).length;
  const admins = allUsers.filter(u => u.role === 'admin').length;
  const cashiers = allUsers.filter(u => u.role === 'cashier').length;

  // «متصل الآن» = عدد المستخدمين المميزين اللي ليهم جلسة **فعلية** على السيرفر،
  // مش تخمين من `last_login`. (نفس المستخدم ممكن يكون فاتح جلستين على جهازين،
  // فالعدّ بالمستخدم مش بالجلسة عشان الكارت يقول «مين مفتوح» مش «كام تبويب».)
  const online = new Set((sessions || []).map(s => s.userId)).size;

  document.getElementById('statTotal').textContent = total;
  document.getElementById('statActive').textContent = active;
  document.getElementById('statAdmins').textContent = admins;
  document.getElementById('statCashiers').textContent = cashiers;
  document.getElementById('statOnline').textContent = online;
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
    'users': 'usersPanel',
    'permissions': 'permissionsPanel',
    'activity': 'activityPanel',
    'sessions': 'sessionsPanel'
  };
  
  document.getElementById(panelMap[tabName])?.classList.add('active');
  
  // Load data for tab
  switch(tabName) {
    case 'users': loadUsers(); break;
    case 'permissions': renderPermissionsTable(); break;
    case 'activity': loadActivity(); break;
    case 'sessions': loadSessions(); break;
  }
}

// ═══════════════════════════════════════════════════════════════
// 🎨 RENDER USERS
// ═══════════════════════════════════════════════════════════════
function renderUsers() {
  const tbody = document.getElementById('usersBody');
  let filtered = [...allUsers];
  
  // Apply filters
  const search = document.getElementById('searchUser')?.value?.toLowerCase() || '';
  const role = document.getElementById('filterRole')?.value || '';
  const status = document.getElementById('filterStatus')?.value || '';
  
  if (search) {
    filtered = filtered.filter(u => 
      u.username?.toLowerCase().includes(search) ||
      u.display_name?.toLowerCase().includes(search)
    );
  }
  if (role) filtered = filtered.filter(u => u.role === role);
  if (status) {
    if (status === 'active') filtered = filtered.filter(u => u.is_active);
    else filtered = filtered.filter(u => !u.is_active);
  }
  
  if (!filtered.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" class="empty-state">
          <div class="empty-state-icon">👥</div>
          <div>${allUsers.length === 0 ? 'لا يوجد مستخدمين' : 'لا توجد نتائج'}</div>
        </td>
      </tr>
    `;
    return;
  }

  // Check if online (last login within 5 minutes)
  const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);

  tbody.innerHTML = filtered.map((u, idx) => {
    const isOnline = u.last_login && new Date(u.last_login) > fiveMinutesAgo;
    const isLastAdmin = u.role === 'admin' && allUsers.filter(x => x.role === 'admin').length === 1;
    
    return `
      <tr>
        <td>${idx + 1}</td>
        <td>
          <div style="display:flex;align-items:center;gap:10px">
            <div class="user-avatar ${u.role}">${(u.display_name || u.username || '?').charAt(0).toUpperCase()}</div>
            <div>
              <div style="font-weight:600">${u.display_name || '-'}</div>
              <div style="font-size:11px;color:var(--text-secondary)">${isOnline ? '🟢 متصل' : '⚫ غير متصل'}</div>
            </div>
          </div>
        </td>
        <td><code style="background:var(--bg-tertiary);padding:4px 8px;border-radius:4px">${u.username}</code></td>
        <td><span class="badge badge-${u.role}">${getRoleLabel(u.role)}</span></td>
        <td class="user-branch-col">${Number(u.work_branch_id || 0) === 0
          ? '<span style="font-size:12px;color:var(--text-secondary)">🏢 كل الفروع</span>'
          : `<span style="font-size:12px">${escapeHtml(u.work_branch_name || ('فرع ' + u.work_branch_id))}</span>`}</td>
        <td>${u.employee_name ? `👤 ${escapeHtml(u.employee_name)}` : '<span style="color:var(--text-secondary);font-size:12px">غير مرتبط</span>'}</td>
        <td><span class="badge badge-${u.is_active ? 'active' : 'inactive'}">${u.is_active ? 'نشط' : 'معطل'}</span></td>
        <td>${formatDateTime(u.last_login)}</td>
        <td>${formatDate(u.created_at)}</td>
        <td class="actions-cell">
          <div class="wh-row-actions">
            <button class="wh-row-btn" onclick="editUser(${u.id})" title="تعديل المستخدم" aria-label="تعديل المستخدم"><i data-lucide="pencil"></i></button>
            <button class="wh-row-btn" onclick="showResetPassword(${u.id})" title="إعادة كلمة المرور" aria-label="إعادة كلمة المرور"><i data-lucide="key-round"></i></button>
            <div class="wh-menu">
              <button class="wh-row-btn" onclick="toggleWhRowMenu(event)" title="إجراءات أكتر" aria-label="إجراءات أكتر"><i data-lucide="more-horizontal"></i></button>
              <div class="wh-menu-list">
                <button class="wh-menu-item" onclick="closeWhRowMenus(); toggleUserStatus(${u.id})"><i data-lucide="${u.is_active ? 'pause' : 'play'}"></i><span>${u.is_active ? 'تعطيل المستخدم' : 'تفعيل المستخدم'}</span></button>
                ${!isLastAdmin ? `<button class="wh-menu-item wh-menu-item--danger" onclick="closeWhRowMenus(); deleteUser(${u.id})"><i data-lucide="trash-2"></i><span>حذف المستخدم</span></button>` : ''}
              </div>
            </div>
          </div>
        </td>
      </tr>
    `;
  }).join('');
  refreshUserIcons(tbody);
}

function filterUsers() { renderUsers(); }

// ═══════════════════════════════════════════════════════════════
// 🎨 RENDER ACTIVITY
// ═══════════════════════════════════════════════════════════════
function renderActivity() {
  const container = document.getElementById('activityList');
  // الفلترة بقت على السيرفر — الصفوف اللي وصلت هي **نتيجة** الفلتر مش مصدر ليه.
  const filtered = activities;

  // السقف بقى معلَن بدل ما يكون مبلوع: لو الإجمالي أكبر من المعروض بنقول كده.
  const capEl = document.getElementById('activityCap');
  if (capEl) {
    capEl.textContent = activityTotal > filtered.length
      ? `معروض أول ${filtered.length} من ${activityTotal.toLocaleString('en-US')} حركة`
      : (filtered.length ? `${filtered.length} حركة` : '');
  }

  if (!filtered.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">📋</div>
        <div>لا توجد سجلات نشاط</div>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered.slice(0, 100).map(a => {
    // استخدام البيانات من الـ API مباشرة أو البحث في allUsers
    const userName = a.display_name || a.username ||
                     allUsers.find(u => u.id === a.user_id)?.display_name ||
                     allUsers.find(u => u.id === a.user_id)?.username || 'النظام';

    const iconClass = a.action?.includes('login') ? 'login' :
                      a.action?.includes('logout') ? 'logout' :
                      a.action?.includes('error') ? 'error' : 'action';
    const icon = iconClass === 'login' ? 'log-in' :
                 iconClass === 'logout' ? 'log-out' :
                 iconClass === 'error' ? 'triangle-alert' : 'file-pen-line';

    return `
      <div class="activity-item">
        <div class="activity-icon ${iconClass}"><i data-lucide="${icon}"></i></div>
        <div class="activity-content">
          <div class="activity-text">
            <strong>${userName}</strong>
            - ${a.action || 'نشاط'}
            ${a.details ? `<span style="color:var(--text-secondary);font-size:12px"> • ${a.details}</span>` : ''}
          </div>
          <div class="activity-time">${formatDateTime(a.timestamp)}</div>
        </div>
      </div>
    `;
  }).join('');
  refreshUserIcons(container);
}

// الفلترة بقت بتعيد الجلب من السيرفر بدل ما تفلتر آخر 100 صف محمّلين
function filterActivity() { loadActivity(); }

// ═══════════════════════════════════════════════════════════════
// 🎨 RENDER SESSIONS
// ═══════════════════════════════════════════════════════════════
function renderSessions() {
  const tbody = document.getElementById('sessionsBody');
  
  if (!sessions.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="empty-state">
          <div class="empty-state-icon">🖥️</div>
          <div>لا توجد جلسات نشطة حالياً</div>
        </td>
      </tr>
    `;
    return;
  }

  const ms = (n) => {
    const m = Math.floor(n / 60000), h = Math.floor(m / 60);
    return h > 0 ? `${h} س ${m % 60} د` : `${m} د`;
  };

  tbody.innerHTML = sessions.map(s => {
    const idle = Date.now() - Number(s.lastActivity || 0);
    return `
      <tr${s.isCurrent ? ' style="background:rgba(59,130,246,0.06)"' : ''}>
        <td>
          <div style="display:flex;align-items:center;gap:10px">
            <div class="user-avatar ${s.role}">${(s.displayName || s.username || '?').charAt(0).toUpperCase()}</div>
            <div>
              <div style="font-weight:600">${escapeHtml(s.displayName || s.username)}${s.isCurrent ? ' <span style="font-size:10px;opacity:.7">(جلستك)</span>' : ''}</div>
              <div style="font-size:11px;color:var(--text-secondary)">${escapeHtml(s.username)}</div>
            </div>
          </div>
        </td>
        <td><span class="badge badge-${s.role}">${getRoleLabel(s.role)}</span></td>
        <td>${formatDateTime(new Date(Number(s.loginTime)))}</td>
        <td>${ms(Number(s.duration) || 0)}</td>
        <td><span class="badge badge-online"><i data-lucide="radio"></i> نشط${idle > 60000 ? ` · آخر نشاط من ${ms(idle)}` : ''}</span></td>
        <td>
          ${s.isCurrent
            ? '<span style="opacity:.5;font-size:11px">—</span>'
            : `<button class="btn btn-sm btn-danger" onclick="terminateSession('${s.sessionKey}')" title="إنهاء الجلسة"><i data-lucide="log-out"></i> إنهاء</button>`}
        </td>
      </tr>
    `;
  }).join('');
  refreshUserIcons(tbody);
}

// ═══════════════════════════════════════════════════════════════
// 👤 USER MODAL
// ═══════════════════════════════════════════════════════════════
// قايمة "الموظف المرتبط" في مودال المستخدم — الربط ده هو اللي بيوجه
// المبيعات والعمولات والتارجت للموظف (users.employee_id)
let _employeesCache = null;
async function populateEmployeeSelect(selectedId) {
  const select = document.getElementById('linkedEmployee');
  if (!select) return;
  try {
    if (!_employeesCache) {
      const res = await fetch('elos-db://employees');
      if (!res.ok) throw new Error(await res.text());
      _employeesCache = await res.json();
    }
    const active = _employeesCache.filter(e => e.status === 'active');
    select.innerHTML = '<option value="">— غير مرتبط —</option>' + active.map(e =>
      `<option value="${e.id}">${escapeHtml(e.name)}${e.job_title ? ' — ' + escapeHtml(e.job_title) : ''}</option>`
    ).join('');
    select.value = selectedId ? String(selectedId) : '';
    if (selectedId && select.value !== String(selectedId)) {
      // الموظف المرتبط مش نشط — نعرضه برضه عشان القيمة متضيعش عند الحفظ
      const emp = _employeesCache.find(e => e.id == selectedId);
      select.innerHTML += `<option value="${selectedId}">${emp ? escapeHtml(emp.name) + ' (موقوف)' : 'موظف #' + selectedId}</option>`;
      select.value = String(selectedId);
    }
  } catch (error) {
    Logger.error('[Users] Error loading employees for link select:', error);
  }
}

// ═══════════════════════════════════════════════════════════════════
// 🏢 فرع عمل المستخدم (Migration 151)
// ───────────────────────────────────────────────────────────────────
// `users` بتتنسخ لكل الفروع عشان الدخول يشتغل أوفلاين، فالحقل ده هو اللي
// بيحدد الحساب يدخل من أنهي أجهزة. بيظهر بس لو المحل فعلاً عنده فروع —
// نفس منطق مبدّل نطاق العرض.
// ═══════════════════════════════════════════════════════════════════
let branchOptionsCache = null;

async function populateWorkBranchSelect(selected) {
  const sel = document.getElementById('workBranch');
  const group = document.getElementById('workBranchGroup');
  if (!sel || !group) return;
  try {
    if (!branchOptionsCache) {
      const r = await fetch('elos-db://branches');
      const d = await r.json();
      branchOptionsCache = Array.isArray(d) ? d : (d.branches || []);
    }
    const active = branchOptionsCache.filter(b => b.is_active !== 0);
    if (active.length < 2) { group.style.display = 'none'; return; }   // محل بفرع واحد
    group.style.display = '';
    sel.innerHTML = '<option value="0">🏢 كل الفروع</option>' +
      active.map(b => `<option value="${b.id}">${b.name}</option>`).join('');
    sel.value = String(selected == null ? 0 : selected);
  } catch (_) { group.style.display = 'none'; }
}

function openUserModal() {
  document.getElementById('userModalTitle').textContent = 'إضافة مستخدم جديد';
  document.getElementById('userForm').reset();
  document.getElementById('userId').value = '';
  document.getElementById('passwordLabel').classList.add('required');
  document.getElementById('passwordHint').textContent = '6 أحرف على الأقل';
  document.getElementById('password').required = true;
  populateEmployeeSelect('');
  populateWorkBranchSelect(0);

  // عرض محرر الصلاحيات حسب الدور الافتراضي (cashier)
  const section = document.getElementById('permissionsSection');
  if (section) {
    section.style.display = 'block';
    section.dataset.loaded = 'true';
    renderPermissionsEditor(ROLE_TEMPLATES.cashier);
  }

  document.getElementById('userModal').classList.add('active');
}

function closeUserModal() {
  document.getElementById('userModal').classList.remove('active');
}

async function editUser(id) {
  const user = allUsers.find(u => u.id === id);
  if (!user) return;

  document.getElementById('userModalTitle').textContent = 'تعديل بيانات المستخدم';
  document.getElementById('userId').value = user.id;
  document.getElementById('username').value = user.username || '';
  document.getElementById('displayName').value = user.display_name || '';
  document.getElementById('password').value = '';
  document.getElementById('role').value = user.role || 'cashier';
  document.getElementById('userStatus').value = user.is_active ? '1' : '0';
  populateEmployeeSelect(user.employee_id);
  populateWorkBranchSelect(user.work_branch_id || 0);

  document.getElementById('passwordLabel').classList.remove('required');
  document.getElementById('passwordHint').textContent = 'اتركها فارغة للإبقاء على القديمة';
  document.getElementById('password').required = false;

  // تحميل محرر الصلاحيات
  const section = document.getElementById('permissionsSection');
  if (section) {
    if (user.role === 'admin') {
      section.style.display = 'none';
    } else {
      section.style.display = 'block';
      section.dataset.loaded = 'true';
      // جلب الصلاحيات المخصصة من السيرفر
      const permData = await fetchUserPermissions(id);
      if (permData && permData.permissions) {
        renderPermissionsEditor(permData.permissions);
      } else {
        renderPermissionsEditor(ROLE_TEMPLATES[user.role] || ROLE_TEMPLATES.viewer);
      }
    }
  }

  document.getElementById('userModal').classList.add('active');
}

async function handleUserSubmit(e) {
  e.preventDefault();

  const id = document.getElementById('userId').value;
  const data = {
    username: document.getElementById('username').value,
    display_name: document.getElementById('displayName').value,
    role: document.getElementById('role').value,
    is_active: document.getElementById('userStatus').value === '1',
    employee_id: document.getElementById('linkedEmployee')?.value || null,
    // 🏢 فرع العمل — 0 = كل الفروع
    work_branch_id: parseInt(document.getElementById('workBranch')?.value || '0') || 0
  };

  const password = document.getElementById('password').value;
  if (password) data.password = password;

  try {
    let response;
    let userId = id;

    if (id) {
      response = await fetch(`elos-db://users/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
    } else {
      if (!password) {
        showToast('كلمة المرور مطلوبة', 'error');
        return;
      }
      response = await fetch('elos-db://users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
    }

    const result = await response.json();

    if (result.success || result.ok) {
      // للمستخدم الجديد، نحتاج الـ ID
      if (!id && result.id) userId = result.id;

      // حفظ الصلاحيات المخصصة (لغير الأدمن فقط)
      if (data.role !== 'admin' && userId) {
        const permissions = collectPermissions();
        const permResult = await saveUserPermissions(userId, permissions);
        if (!permResult.success) {
          Logger.warn('[Permissions] Could not save custom permissions:', permResult.error);
        }
      }

      showToast(id ? 'تم تعديل المستخدم بنجاح' : 'تم إضافة المستخدم بنجاح', 'success');

      if (!id) {
        addUserToRecentList(data.username);
      }

      closeUserModal();
      await loadUsers();
    } else {
      showToast(result.error || 'حدث خطأ', 'error');
    }
  } catch (error) {
    Logger.error('Error saving user:', error);
    showToast('خطأ في حفظ البيانات', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🗑️ DELETE USER
// ═══════════════════════════════════════════════════════════════
function deleteUser(id) {
  document.getElementById('deleteUserId').value = id;
  document.getElementById('deleteModal').classList.add('active');
}

function closeDeleteModal() {
  document.getElementById('deleteModal').classList.remove('active');
}

async function confirmDelete() {
  const id = document.getElementById('deleteUserId').value;
  
  try {
    const response = await fetch(`elos-db://users/${id}`, { method: 'DELETE' });
    const result = await response.json();
    
    if (result.success || result.ok) {
      showToast('تم حذف المستخدم بنجاح', 'success');
      closeDeleteModal();
      await loadUsers();
    } else {
      showToast(result.error || 'حدث خطأ', 'error');
    }
  } catch (error) {
    showToast('خطأ في حذف المستخدم', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔄 TOGGLE STATUS
// ═══════════════════════════════════════════════════════════════
async function toggleUserStatus(id) {
  const user = allUsers.find(u => u.id === id);
  if (!user) return;
  
  try {
    const response = await fetch(`elos-db://users/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !user.is_active })
    });
    
    const result = await response.json();
    
    if (result.success || result.ok) {
      showToast(user.is_active ? 'تم تعطيل المستخدم' : 'تم تفعيل المستخدم', 'success');
      await loadUsers();
    } else {
      showToast(result.error || 'حدث خطأ', 'error');
    }
  } catch (error) {
    showToast('خطأ في تغيير الحالة', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔑 RESET PASSWORD
// ═══════════════════════════════════════════════════════════════
function showResetPassword(userId) {
  document.getElementById('resetUserId').value = userId;
  // مسح الحقول
  document.getElementById('newPasswordInput').value = '';
  document.getElementById('confirmPasswordInput').value = '';
  document.getElementById('newPasswordInput').type = 'password';
  document.getElementById('resetPasswordModal').classList.add('active');
}

function closeResetModal() {
  document.getElementById('resetPasswordModal').classList.remove('active');
}

function toggleResetPasswordVisibility() {
  const input = document.getElementById('newPasswordInput');
  const confirmInput = document.getElementById('confirmPasswordInput');
  if (input.type === 'password') {
    input.type = 'text';
    confirmInput.type = 'text';
  } else {
    input.type = 'password';
    confirmInput.type = 'password';
  }
}

async function confirmResetPassword() {
  const userId = document.getElementById('resetUserId').value;
  const newPassword = document.getElementById('newPasswordInput').value.trim();
  const confirmPassword = document.getElementById('confirmPasswordInput').value.trim();

  // التحقق من الإدخال
  if (!newPassword) {
    showToast('أدخل كلمة المرور الجديدة', 'error');
    return;
  }

  if (newPassword.length < 6) {
    showToast('كلمة المرور يجب أن تكون 6 أحرف على الأقل', 'error');
    return;
  }

  if (newPassword !== confirmPassword) {
    showToast('كلمتا المرور غير متطابقتين', 'error');
    return;
  }

  try {
    const response = await fetch(`elos-db://users/${userId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: newPassword })
    });

    const result = await response.json();

    if (result.success || result.ok) {
      showToast('تم تغيير كلمة المرور بنجاح', 'success');
      closeResetModal();
    } else {
      showToast(result.error || 'حدث خطأ', 'error');
    }
  } catch (error) {
    showToast('خطأ في تغيير كلمة المرور', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🖥️ SESSION MANAGEMENT
// ═══════════════════════════════════════════════════════════════
// ⚠️ الدالتين دول كانوا **تمثيل**: بيعرضوا توست «تم» من غير أي طلب للسيرفر،
//    و«إنهاء الكل» كان بيفضّي مصفوفة محلية فالجدول يبان فاضي وأول رفرش يرجّع
//    كله. دلوقتي بيمروا على راوت `session-terminate` الحقيقي، والنتيجة بتتقرا
//    من رد السيرفر مش بتتفترض.
async function terminateSession(sessionKey) {
  const target = (sessions || []).find(s => s.sessionKey === sessionKey);
  const who = target ? (target.displayName || target.username) : 'هذا المستخدم';
  const confirmed = await showConfirm(`هل تريد إنهاء جلسة ${who}؟ هيتسجّل خروجه فورًا.`, 'إنهاء الجلسة', 'إلغاء', 'warning');
  if (!confirmed) return;

  try {
    const res = await fetch('elos-db://session-terminate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_key: sessionKey })
    });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    showToast(`تم إنهاء ${data.killed} جلسة`, 'success');
    await loadSessions();
  } catch (error) {
    Logger.error('terminateSession:', error);
    showToast('فشل إنهاء الجلسة', 'error');
  }
}

async function terminateAllSessions() {
  const others = (sessions || []).filter(s => !s.isCurrent).length;
  if (!others) { showToast('مفيش جلسات تانية مفتوحة', 'info'); return; }

  const confirmed = await showConfirm(
    `هل تريد إنهاء ${others} جلسة؟ كل المستخدمين دول هيتسجّل خروجهم فورًا (جلستك مستثناة).`,
    'إنهاء الكل', 'إلغاء', 'danger');
  if (!confirmed) return;

  try {
    const res = await fetch('elos-db://session-terminate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true })
    });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    showToast(`تم إنهاء ${data.killed} جلسة`, 'success');
    await loadSessions();
  } catch (error) {
    Logger.error('terminateAllSessions:', error);
    showToast('فشل إنهاء الجلسات', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📥 EXPORT
// ═══════════════════════════════════════════════════════════════
function exportUsers() {
  const csv = [
    ['ID', 'اسم المستخدم', 'الاسم المعروض', 'الصلاحية', 'الحالة', 'آخر دخول', 'تاريخ الإنشاء'].join(','),
    ...allUsers.map(u => [
      u.id,
      u.username,
      u.display_name || '',
      getRoleLabel(u.role),
      u.is_active ? 'نشط' : 'معطل',
      u.last_login ? new Date(u.last_login).toLocaleString('ar-EG-u-nu-latn') : '',
      u.created_at ? new Date(u.created_at).toLocaleString('ar-EG-u-nu-latn') : ''
    ].join(','))
  ].join('\n');
  
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `users_${new Date().toISOString().split('T')[0]}.csv`;
  link.click();
  
  showToast('تم تصدير البيانات بنجاح', 'success');
}

// ═══════════════════════════════════════════════════════════════
// 🎲 GENERATE PASSWORD
// ═══════════════════════════════════════════════════════════════
function generatePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$';
  let password = '';
  for (let i = 0; i < 12; i++) {
    password += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  document.getElementById('password').value = password;
  document.getElementById('password').type = 'text';
  showToast('تم توليد كلمة مرور عشوائية', 'success');
  
  // Hide after 3 seconds
  setTimeout(() => {
    document.getElementById('password').type = 'password';
  }, 3000);
}

// ═══════════════════════════════════════════════════════════════
// 🛠️ UTILITY FUNCTIONS
// ═══════════════════════════════════════════════════════════════
function populateUserSelects() {
  const select = document.getElementById('filterActivityUser');
  if (select) {
    const options = allUsers.map(u => `<option value="${u.id}">${u.display_name || u.username}</option>`).join('');
    select.innerHTML = '<option value="">الكل</option>' + options;
  }
}

function getRoleLabel(role) {
  const labels = {
    'admin': '👑 مدير',
    'cashier': '💼 كاشير',
    'viewer': '👁️ مشاهد'
  };
  return labels[role] || role;
}

function formatDate(dateString) {
  if (!dateString) return '-';
  return new Date(dateString).toLocaleDateString('ar-EG-u-nu-latn');
}

function formatDateTime(dateString) {
  if (!dateString) return '-';
  return new Date(dateString).toLocaleString('ar-EG-u-nu-latn');
}

function getTimeDiff(start, end) {
  const diff = Math.abs(end - start);
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(minutes / 60);
  
  if (hours > 0) {
    return `${hours} ساعة ${minutes % 60} دقيقة`;
  }
  return `${minutes} دقيقة`;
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
// 🔐 PERMISSIONS EDITOR - محرر الصلاحيات المخصصة
// ═══════════════════════════════════════════════════════════════

const RESOURCE_NAMES = {
  'devices':     'الأجهزة',
  'sales':       'المبيعات',
  'purchases':   'المشتريات',
  'cash_ledger': 'الخزينة',
  'clients':     'العملاء',
  'suppliers':   'الموردين',
  'partners':    'الشركاء',
  'employees':   'الموظفين',
  'expenses':    'المصروفات',
  'dashboard':   'لوحة التحكم',
  'analytics':   'التحليلات',
  'inventory':   'المخزون',
  'warehouses':  'المخازن',
  'accessories': 'الإكسسوارات',
  'blacklist':   'القائمة السوداء',
  'reminders':   'التذكيرات',
  'settings':    'الإعدادات',
  'repairs':     'الصيانة',
  'transfers':   'التحويلات',
  // كانوا ناقصين: الباك اند بيستخدمهم فعلاً (تقارير الزكاة/هامش الربح تحت
  // `reports`، وحملات واتساب تحت `marketing`) ومن غيرهم المدير ما كانش
  // يقدر يمنحهم لمستخدم مخصص — الصفحة تبان والخدمة ترفض.
  'reports':     'التقارير',
  'marketing':   'حملات واتساب'
};

// خريطة الـSPA هي المصدر الكانوني؛ users-manager بيتحمّل داخل iframe بعد الـshell.
// permissionLabel يحدد الصفحات اللي تظهر في محرر الصلاحيات، وبكده اسم الصفحة
// وموردها ومسار السايدبار يتضافوا في موضع واحد فقط.
const PERMISSION_ROUTE_MAP = window.parent?.ELOS_PERMISSION_ROUTE_MAP || window.ELOS_PERMISSION_ROUTE_MAP || {};
const PERMISSION_PAGE_ENTRIES = Object.values(PERMISSION_ROUTE_MAP).filter(item => item.permissionLabel);

// ⚠️ الخريطة بتيجي من الـshell (`spa/app.js`) عبر `window.parent` — وده شغال
//    في المسار الحقيقي (الصفحة بتتحمّل جوه iframe). **لكن لو الصفحة اتفتحت
//    لوحدها** (برّه الـSPA) الخريطة بتبقى `{}` والمحرر بيرسم **صفر صفحات
//    من غير أي خطأ** — محرر صلاحيات فاضي بالصمت أخطر من واحد بيقع.
//    مش بنعمل نسخة احتياطية هنا (ده بيرجّع التكرار اللي المهمة شالته)،
//    بنقول الحقيقة بدل ما نرسم فراغ.
if (!PERMISSION_PAGE_ENTRIES.length) {
  Logger.error('[PERMS] خريطة الصلاحيات مش متاحة — الصفحة لازم تتفتح من داخل التطبيق');
  document.addEventListener('DOMContentLoaded', () => {
    const box = document.getElementById('permissionsPanel');
    if (box && !box.querySelector('.perm-map-missing')) {
      const warn = document.createElement('div');
      warn.className = 'perm-map-missing';
      warn.style.cssText = 'margin:0 0 14px;padding:12px 16px;border-radius:10px;font-weight:600;'
        + 'background:rgba(239,68,68,0.10);border:1px solid rgba(239,68,68,0.35)';
      warn.textContent = '⚠️ قائمة الصفحات مش متاحة لأن الصفحة اتفتحت برّه التطبيق — '
        + 'افتحها من القائمة الجانبية عشان تقدر تعدّل صلاحيات الصفحات.';
      box.prepend(warn);
    }
  });
}
const PERM_PAGE_NAMES = Object.fromEntries(PERMISSION_PAGE_ENTRIES.map(item => [item.page, item.permissionLabel]));
const PAGE_RESOURCE_HINTS = Object.fromEntries(PERMISSION_PAGE_ENTRIES.map(item => [item.page, item.resource]));
// صفحات تفعيلها بيدي **قراءة بس** لموردها (التعديل فيها حساس — يتدي يدوياً من «متقدم»)
const PERM_READ_ONLY_PAGES = new Set(['index.html', 'settings.html', 'users.html', 'employees.html', 'partners.html', 'reports.html']);

const CAPABILITY_NAMES = {
  'canViewReports':     'عرض التقارير',
  'canViewCash':        'عرض الخزينة',
  'canViewCashDrawer':  'درج الكاش (نقطة البيع)',
  'canViewPosInvoices': 'فواتير نقطة البيع',
  'canExport':          'تصدير البيانات',
  'canDeleteRecords':   'حذف البيانات',
  'canEditSettings':    'تعديل الإعدادات',
  'canManageUsers':     'إدارة المستخدمين',
  'canEditPrices':      'تغيير السعر أثناء البيع'
};

// القوالب الافتراضية (مطابقة للـ backend)
const ROLE_TEMPLATES = {
  cashier: {
    homePage: 'pos.html',
    pages: ['pos.html', 'clients.html', 'inventory.html', 'repairs.html', 'transfers.html'],
    resources: {
      devices: { read: true, write: true, delete: false },
      sales: { read: true, write: true, delete: true },
      purchases: { read: true, write: true, delete: true },
      cash_ledger: { read: true, write: true, delete: false },
      clients: { read: true, write: true, delete: false },
      expenses: { read: true, write: true, delete: false },
      inventory: { read: true, write: false, delete: false },
      warehouses: { read: true, write: true, delete: false },
      accessories: { read: true, write: true, delete: true },
      blacklist: { read: true, write: true, delete: false },
      reminders: { read: true, write: true, delete: false },
      repairs: { read: true, write: true, delete: false },
      transfers: { read: true, write: false, delete: false },
      settings: { read: true, write: false, delete: false },
      dashboard: { read: true, write: false, delete: false }
    },
    capabilities: {
      canManageUsers: false, canViewReports: false, canEditSettings: false,
      canDeleteRecords: false, canViewCash: false, canExport: false,
      canViewCashDrawer: true, canViewPosInvoices: true, canEditPrices: true
    }
  },
  viewer: {
    homePage: 'inventory.html',
    pages: ['inventory.html', 'reports.html'],
    resources: {
      devices: { read: true, write: false, delete: false },
      sales: { read: true, write: false, delete: false },
      purchases: { read: true, write: false, delete: false },
      cash_ledger: { read: true, write: false, delete: false },
      clients: { read: true, write: false, delete: false },
      suppliers: { read: true, write: false, delete: false },
      partners: { read: true, write: false, delete: false },
      expenses: { read: true, write: false, delete: false },
      dashboard: { read: true, write: false, delete: false },
      analytics: { read: true, write: false, delete: false },
      reports: { read: true, write: false, delete: false },
      inventory: { read: true, write: false, delete: false },
      warehouses: { read: true, write: false, delete: false },
      accessories: { read: true, write: false, delete: false },
      settings: { read: true, write: false, delete: false }
    },
    capabilities: {
      canManageUsers: false, canViewReports: true, canEditSettings: false,
      canDeleteRecords: false, canViewCash: false, canExport: false,
      canViewCashDrawer: true, canViewPosInvoices: true, canEditPrices: true
    }
  }
};

// عرض/إخفاء محرر الصلاحيات حسب الدور
function togglePermissionsSection() {
  const role = document.getElementById('role').value;
  const section = document.getElementById('permissionsSection');
  if (!section) return;

  if (role === 'admin') {
    section.style.display = 'none';
  } else {
    section.style.display = 'block';
    // لو مفيش بيانات محملة، حمّل القالب الافتراضي
    if (!section.dataset.loaded) {
      renderPermissionsEditor(ROLE_TEMPLATES[role] || ROLE_TEMPLATES.viewer);
      section.dataset.loaded = 'true';
    }
  }
}

// عرض محرر الصلاحيات
function renderPermissionsEditor(perms) {
  if (!perms) return;

  // الصفحة الرئيسية
  const homeSelect = document.getElementById('permHomePage');
  if (homeSelect) {
    homeSelect.innerHTML = Object.entries(PERM_PAGE_NAMES)
      .map(([page, name]) => `<option value="${page}" ${perms.homePage === page ? 'selected' : ''}>${name}</option>`)
      .join('');
  }

  // الصفحات المتاحة
  const pagesDiv = document.getElementById('permPages');
  if (pagesDiv) {
    const allowedPages = perms.pages || [];
    pagesDiv.innerHTML = Object.entries(PERM_PAGE_NAMES).map(([page, name]) => {
      const checked = allowedPages.includes(page) ? 'checked' : '';
      return `<label style="display:flex;align-items:center;gap:6px;font-size:12px;padding:4px 8px;background:var(--bg-tertiary);border-radius:6px;cursor:pointer">
        <input type="checkbox" class="perm-page-cb" value="${page}" ${checked} style="accent-color:var(--primary)"> ${name}
      </label>`;
    }).join('');
    // ✅ تفعيل صفحة → تفعيل قراءة موردها تلقائياً (وإلا الصفحة هتفتح فاضية بـ 403)
    //    + **التعديل** للصفحات التشغيلية: المدير كان بيفعّل «التحويلات» للكاشير
    //    والصفحة تفتح وكل عملية ترد «ليس لديك صلاحية التعديل» — وجدول الموارد
    //    كان مخفي فمفيش طريقة يديله تعديل (2026-09-21). الصفحات الحساسة
    //    (الإعدادات/المستخدمين/الموظفين/الشركاء/التقارير/الرئيسية) قراءة بس.
    pagesDiv.onchange = (e) => {
      const cb = e.target;
      if (!cb.classList?.contains('perm-page-cb') || !cb.checked) return;
      const res = PAGE_RESOURCE_HINTS[cb.value];
      if (!res) return;
      const readCb = document.querySelector(`.perm-res-cb[data-res="${res}"][data-action="read"]`);
      if (readCb && !readCb.checked) readCb.checked = true;
      if (!PERM_READ_ONLY_PAGES.has(cb.value)) {
        const writeCb = document.querySelector(`.perm-res-cb[data-res="${res}"][data-action="write"]`);
        if (writeCb && !writeCb.checked) {
          writeCb.checked = true;
          if (typeof showToast === 'function') showToast(`اتفعّلت القراءة والتعديل لـ«${RESOURCE_NAMES[res] || res}» — من «متقدم» تقدر تخليها قراءة بس`, 'info', 4000);
        }
      }
    };
  }

  // صلاحيات الموارد
  const tbody = document.getElementById('permResources');
  if (tbody) {
    const resources = perms.resources || {};
    tbody.innerHTML = Object.entries(RESOURCE_NAMES).map(([res, name]) => {
      const r = resources[res] || (
        res === 'transfers' && allowedPages.includes('transfers.html')
          ? { read: true, write: false, delete: false }
          : { read: false, write: false, delete: false }
      );
      return `<tr style="border-bottom:1px solid var(--border)">
        <td style="padding:6px 10px;font-weight:500">${name}</td>
        <td style="padding:6px;text-align:center"><input type="checkbox" class="perm-res-cb" data-res="${res}" data-action="read" ${r.read ? 'checked' : ''} style="accent-color:var(--success)"></td>
        <td style="padding:6px;text-align:center"><input type="checkbox" class="perm-res-cb" data-res="${res}" data-action="write" ${r.write ? 'checked' : ''} style="accent-color:var(--warning)"></td>
        <td style="padding:6px;text-align:center"><input type="checkbox" class="perm-res-cb" data-res="${res}" data-action="delete" ${r.delete ? 'checked' : ''} style="accent-color:var(--danger)"></td>
      </tr>`;
    }).join('');
  }

  // صلاحيات خاصة
  const capsDiv = document.getElementById('permCapabilities');
  if (capsDiv) {
    const caps = perms.capabilities || {};
    const maxDiscount = Number(caps.maxDiscountPercent) || 0;

    capsDiv.innerHTML = Object.entries(CAPABILITY_NAMES).map(([cap, name]) => {
      const checked = caps[cap] ? 'checked' : '';

      // canEditPrices: نضيف input رقمي للنسبة المسموحة
      if (cap === 'canEditPrices') {
        const isChecked = caps[cap] ? true : false;
        return `<div style="display:flex;flex-direction:column;gap:6px;padding:6px 8px;background:var(--bg-tertiary);border-radius:6px;">
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer">
            <input type="checkbox" class="perm-cap-cb" value="${cap}" ${checked} style="accent-color:var(--primary)"
              onchange="document.getElementById('maxDiscountRow').style.display = this.checked ? 'flex' : 'none'"> ${name}
          </label>
          <div id="maxDiscountRow" style="display:${isChecked ? 'flex' : 'none'};align-items:center;gap:6px;padding:2px 0 0 20px;font-size:11px;color:var(--text-secondary);">
            <span>الحد الأقصى للتخفيض:</span>
            <input type="number" id="maxDiscountPercent" value="${maxDiscount}" min="0" max="100" step="1"
              style="width:55px;padding:3px 6px;border:1px solid var(--border);border-radius:4px;text-align:center;font-size:12px;font-weight:600;background:var(--bg-primary);color:var(--text-primary);">
            <span>%</span>
            <span style="font-size:10px;color:var(--text-muted);">(0 = بدون حد)</span>
          </div>
        </div>`;
      }

      return `<label style="display:flex;align-items:center;gap:6px;font-size:12px;padding:4px 8px;background:var(--bg-tertiary);border-radius:6px;cursor:pointer">
        <input type="checkbox" class="perm-cap-cb" value="${cap}" ${checked} style="accent-color:var(--primary)"> ${name}
      </label>`;
    }).join('');
  }
}

// جمع الصلاحيات من الـ checkboxes
function collectPermissions() {
  const homePage = document.getElementById('permHomePage')?.value || 'pos.html';

  // الصفحات
  const pages = [];
  document.querySelectorAll('.perm-page-cb:checked').forEach(cb => {
    pages.push(cb.value);
  });

  // الموارد
  const resources = {};
  document.querySelectorAll('.perm-res-cb').forEach(cb => {
    const res = cb.dataset.res;
    const action = cb.dataset.action;
    if (!resources[res]) resources[res] = { read: false, write: false, delete: false };
    resources[res][action] = cb.checked;
  });

  // ✅ شبكة أمان: أي صفحة متفعّلة لازم مورد القراءة بتاعها يتفعّل معاها
  pages.forEach(page => {
    const res = PAGE_RESOURCE_HINTS[page];
    if (!res) return;
    if (!resources[res]) resources[res] = { read: false, write: false, delete: false };
    resources[res].read = true;
  });

  // القدرات
  const capabilities = {};
  Object.keys(CAPABILITY_NAMES).forEach(cap => {
    capabilities[cap] = false;
  });
  document.querySelectorAll('.perm-cap-cb:checked').forEach(cb => {
    capabilities[cb.value] = true;
  });

  // ✅ نسبة الحد الأقصى للتخفيض
  const maxDiscountInput = document.getElementById('maxDiscountPercent');
  capabilities.maxDiscountPercent = maxDiscountInput ? (Number(maxDiscountInput.value) || 0) : 0;

  return { homePage, pages, resources, capabilities };
}

// إعادة الصلاحيات للقالب الافتراضي حسب الدور المحدد
function resetToRoleDefaults() {
  const role = document.getElementById('role').value;
  const template = ROLE_TEMPLATES[role] || ROLE_TEMPLATES.viewer;
  renderPermissionsEditor(template);
  showToast('تم إعادة الصلاحيات للقالب الافتراضي', 'success');
}

// جلب صلاحيات مستخدم من الـ API
async function fetchUserPermissions(userId) {
  try {
    const response = await fetch(`elos-db://users/${userId}/permissions`);
    if (!response.ok) return null;
    const data = await response.json();
    return data;
  } catch (e) {
    Logger.error('[Permissions] Error fetching:', e);
    return null;
  }
}

// حفظ صلاحيات مستخدم
async function saveUserPermissions(userId, permissions) {
  try {
    const response = await fetch(`elos-db://users/${userId}/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissions })
    });
    return await response.json();
  } catch (e) {
    Logger.error('[Permissions] Error saving:', e);
    return { success: false, error: e.message };
  }
}

// ربط event listener على الـ role dropdown
document.getElementById('role')?.addEventListener('change', () => {
  const role = document.getElementById('role').value;
  const section = document.getElementById('permissionsSection');
  if (role === 'admin') {
    if (section) section.style.display = 'none';
  } else {
    if (section) {
      section.style.display = 'block';
      renderPermissionsEditor(ROLE_TEMPLATES[role] || ROLE_TEMPLATES.viewer);
    }
  }
});

// ═══════════════════════════════════════════════════════════════
// 📊 PERMISSIONS TABLE - عرض جدول صلاحيات المستخدمين
// ═══════════════════════════════════════════════════════════════
async function renderPermissionsTable() {
  const tbody = document.getElementById('permissionsTableBody');
  if (!tbody) return;

  if (!allUsers.length) await loadUsers();

  const nonAdminUsers = allUsers.filter(u => u.is_active);
  if (!nonAdminUsers.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-state"><div class="empty-state-icon">🔐</div><div>لا يوجد مستخدمين</div></td></tr>';
    return;
  }

  // جلب صلاحيات كل مستخدم
  const rows = [];
  for (const user of nonAdminUsers) {
    let permData = null;
    let isCustom = false;

    if (user.role !== 'admin') {
      try {
        const resp = await fetch(`elos-db://users/${user.id}/permissions`);
        if (resp.ok) {
          permData = await resp.json();
          isCustom = permData.isCustom || false;
        }
      } catch (e) { /* ignore */ }
    }

    const perms = permData?.permissions || ROLE_TEMPLATES[user.role] || {};
    const pages = perms.pages || [];
    const caps = perms.capabilities || {};

    const pageNames = user.role === 'admin' ? 'كل الصفحات' :
      pages.map(p => PERM_PAGE_NAMES[p] || p).join('، ') || '-';

    const activeCaps = user.role === 'admin' ? 'كل القدرات' :
      Object.entries(caps).filter(([, v]) => v).map(([k]) => CAPABILITY_NAMES[k] || k).join('، ') || 'لا يوجد';

    rows.push(`
      <tr>
        <td>
          <div style="display:flex;align-items:center;gap:8px">
            <div class="user-avatar ${user.role}">${(user.display_name || user.username || '?').charAt(0).toUpperCase()}</div>
            <div>
              <div style="font-weight:600;font-size:13px">${user.display_name || user.username}</div>
              <div style="font-size:11px;color:var(--text-secondary)">${user.username}</div>
            </div>
          </div>
        </td>
        <td><span class="badge badge-${user.role}">${getRoleLabel(user.role)}</span></td>
        <td style="font-size:12px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${pageNames}">${pageNames}</td>
        <td style="font-size:12px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${activeCaps}">${activeCaps}</td>
        <td>
          ${user.role === 'admin' ? '<span class="badge badge-admin" style="font-size:10px">ثابت</span>' :
            isCustom ? '<span class="badge badge-warning" style="font-size:10px">مخصص</span>' :
            '<span class="badge badge-secondary" style="font-size:10px">افتراضي</span>'}
        </td>
        <td>
          ${user.role !== 'admin' ? `<button class="wh-row-btn" onclick="editUser(${user.id})" title="تعديل الصلاحيات" aria-label="تعديل الصلاحيات"><i data-lucide="pencil"></i></button>` : '-'}
        </td>
      </tr>
    `);
  }

  tbody.innerHTML = rows.join('');
  refreshUserIcons(tbody);
}

// ═══════════════════════════════════════════════════════════════
// 📝 EVENT LISTENERS
// ═══════════════════════════════════════════════════════════════
// Close modals on outside click
['userModal', 'deleteModal', 'resetPasswordModal'].forEach(id => {
  document.getElementById(id)?.addEventListener('click', (e) => {
    if (e.target.id === id) {
      document.getElementById(id).classList.remove('active');
    }
  });
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeUserModal();
    closeDeleteModal();
    closeResetModal();
  }
  
  if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'n') {
    e.preventDefault();
    openUserModal();
  }
});

// ═══════════════════════════════════════════════════════════════
// 🚀 INITIALIZATION
// ═══════════════════════════════════════════════════════════════
(async function init() {
  Logger.log('🔐 ELOS User Management v2.1 - Initializing...');
  
  await loadUsers();
  await loadActivity();
  // كارت «متصل الآن» بقى بيتغذى من الجلسات الفعلية، فلازم تتحمّل من البداية —
  // من غير كده الكارت كان هيقول صفر لحد ما المستخدم يفتح تبويب الجلسات.
  await loadSessions();

  // ✅ Auto-refresh every 30 seconds - باستخدام IntervalManager
  const autoRefresh = () => {
    if (currentTab === 'users') loadUsers();
    else if (currentTab === 'sessions') loadSessions();
  };

  if (window.IntervalManager) {
    window.IntervalManager.set('users-manager-refresh', autoRefresh, 30000);
  } else {
    setInterval(autoRefresh, 30000);
  }
  
  refreshUserIcons(document.body);
  Logger.log('✅ ELOS User Management Ready!');
})();

