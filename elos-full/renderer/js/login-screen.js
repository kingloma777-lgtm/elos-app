// login-screen.js — منطق شاشة الدخول
// اتشال من جوه login.html. لازم يفضل **قبل** messages-ar.js و
// login-enhancements.js زي ما كان بالظبط.

const form = document.getElementById('form');
const btn = document.getElementById('btn');
const btnText = document.getElementById('btnText');
const error = document.getElementById('error');
const success = document.getElementById('success');
const usernameInput = document.getElementById('username');
const passwordInput = document.getElementById('password');
const rememberCheckbox = document.getElementById('remember');

// ═══════════════════════════════════════════════════════════════════
// 🔑 أدوار المستخدمين محلياً
// ───────────────────────────────────────────────────────────────────
// راوت `users/active` بيرجّع **الأسماء بس** بقصد — إضافة الدور هناك
// معناها إن أي حد واقف قدام الماكينة يعرف مين المدير من غير ما يدخل.
// فبنتعلّم الدور **بعد** أول دخول ناجح ونفتكره على الجهاز.
// ═══════════════════════════════════════════════════════════════════
const ROLES_KEY = 'elos_user_roles';

function isAdminRole(role) {
  const r = String(role || '').trim().toLowerCase();
  return r === 'admin' || r === 'owner' || r === 'مدير';
}

function roleOf(username) {
  if (!username) return '';
  try {
    const map = JSON.parse(localStorage.getItem(ROLES_KEY) || '{}');
    return map[String(username).toLowerCase()] || '';
  } catch (e) { return ''; }
}

// «تذكرني» بيتقفل للكاشير — الراحة دي للمدير على جهازه.
// المستخدم اللي دوره لسه مش معروف بيتعامل كـكاشير (الافتراضي الآمن).
function applyRememberVisibility(username) {
  const admin = isAdminRole(roleOf(username));
  ['rememberWrap', 'rememberWrap2'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = admin ? '' : 'none';
  });
  if (!admin) {
    if (rememberCheckbox) rememberCheckbox.checked = false;
    const r2 = document.getElementById('remember2');
    if (r2) r2.checked = false;
    try { localStorage.removeItem('elos_saved_pw'); } catch (e) {}
  }
}

function rememberRole(username, role) {
  if (!username || !role) return;
  try {
    const map = JSON.parse(localStorage.getItem(ROLES_KEY) || '{}');
    map[String(username).toLowerCase()] = String(role);
    localStorage.setItem(ROLES_KEY, JSON.stringify(map));
  } catch (e) {}
}
const userPicker = document.getElementById('userPicker');
const passwordForm = document.querySelector('.password-form');
const usernameForm = document.querySelector('.username-form');
const userCards = document.getElementById('userCards');
const selectedUserDisplay = document.getElementById('selectedUserDisplay');
const selectedUserAvatar = document.getElementById('selectedUserAvatar');
const selectedUserName = document.getElementById('selectedUserName');
const changeUserLink = document.getElementById('changeUserLink');
const btnClose = document.getElementById('btnCloseHeader');
const btnMin = document.getElementById('btnMinHeader');
const forgotBtn = document.getElementById('forgotBtn');
const capsWarning = document.getElementById('capsWarning');
const passwordToggle = document.getElementById('passwordToggle');
const forgotModal = document.getElementById('forgotModal');
const closeModal = document.getElementById('closeModal');
const closeModalBtn = document.getElementById('closeModalBtn');
const rateLimitWarning = document.getElementById('rateLimitWarning');
const rateLimitTimer = document.getElementById('rateLimitTimer');

let selectedUsername = '';
let recentUsers = [];

// ✅ Rate Limiting
let loginAttempts = [];
let rateLimitTimeout = null;
const MAX_ATTEMPTS = 5;
const LOCKOUT_TIME = 15 * 60 * 1000;

function checkRateLimit() {
  const now = Date.now();
  loginAttempts = loginAttempts.filter(time => now - time < LOCKOUT_TIME);
  
  if (loginAttempts.length >= MAX_ATTEMPTS) {
    const oldestAttempt = loginAttempts[0];
    const waitTime = LOCKOUT_TIME - (now - oldestAttempt);
    
    if (waitTime > 0) {
      showRateLimitWarning(waitTime);
      return false;
    }
  }
  
  return true;
}

function addLoginAttempt() {
  loginAttempts.push(Date.now());
  try {
    localStorage.setItem('elos_login_attempts', JSON.stringify(loginAttempts));
  } catch (e) {
    console.error('Failed to save login attempts:', e);
  }
}

function showRateLimitWarning(waitTime) {
  hideError();
  hideSuccess();
  rateLimitWarning.classList.add('show');
  btn.disabled = true;
  
  const updateTimer = () => {
    const remaining = Math.max(0, waitTime - (Date.now() - loginAttempts[0]));
    
    if (remaining <= 0) {
      hideRateLimitWarning();
      return;
    }
    
    const minutes = Math.floor(remaining / 60000);
    const seconds = Math.floor((remaining % 60000) / 1000);
    rateLimitTimer.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
    
    rateLimitTimeout = setTimeout(updateTimer, 1000);
  };
  
  updateTimer();
}

function hideRateLimitWarning() {
  rateLimitWarning.classList.remove('show');
  btn.disabled = false;
  if (rateLimitTimeout) {
    clearTimeout(rateLimitTimeout);
    rateLimitTimeout = null;
  }
}

try {
  const stored = localStorage.getItem('elos_login_attempts');
  if (stored) {
    loginAttempts = JSON.parse(stored);
    checkRateLimit();
  }
} catch (e) {
  loginAttempts = [];
}

// ═══════════════════════════════════════
// WINDOW CONTROLS (Windows-style: minimize & close)
// ═══════════════════════════════════════
if (btnClose) {
  btnClose.addEventListener('click', () => {
    if (window.authBridge && window.authBridge.closeWindow) {
      window.authBridge.closeWindow();
    } else {
      console.log('window-close');
    }
  });
}

if (btnMin) {
  btnMin.addEventListener('click', () => {
    if (window.authBridge && window.authBridge.minimizeWindow) {
      window.authBridge.minimizeWindow();
    } else {
      console.log('window-minimize');
    }
  });
}

// ═══════════════════════════════════════
// VIEW MANAGEMENT (CRITICAL FIX)
// ═══════════════════════════════════════
function showOnly(view) {
  // Hide all views
  if (userPicker) userPicker.classList.add('hidden');
  if (passwordForm) passwordForm.classList.remove('show');
  if (usernameForm) usernameForm.classList.remove('show');
  
  // Show only requested view
  if (view === 'picker' && userPicker) {
    userPicker.classList.remove('hidden');
  } else if (view === 'password' && passwordForm) {
    passwordForm.classList.add('show');
  } else if (view === 'username' && usernameForm) {
    usernameForm.classList.add('show');
  }
}

// ═══════════════════════════════════════
// USER PICKER LOGIC
// ═══════════════════════════════════════
function getInitials(username) {
  if (!username) return '?';
  const parts = username.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return username.substring(0, 2).toUpperCase();
}

// جلب كل المستخدمين من قاعدة البيانات
async function fetchAllUsers() {
  try {
    // ═══════════════════════════════════════════════════════════════════
    // 🔗 CLIENT MODE SUPPORT - جلب المستخدمين من السيرفر الصحيح
    // ═══════════════════════════════════════════════════════════════════
    const isClientMode = localStorage.getItem('elos_mode') === 'client';
    const serverIP = localStorage.getItem('elos_server_ip');
    const serverPort = localStorage.getItem('elos_server_port') || '48572';

    let baseURL = 'http://127.0.0.1:48572';
    if (isClientMode && serverIP) {
      baseURL = `http://${serverIP}:${serverPort}`;
      console.log('[Login] 🔗 CLIENT MODE - Fetching users from:', baseURL);
    }

    const response = await fetch(`${baseURL}/users/active`);
    if (response.ok) {
      const data = await response.json();
      if (data.success && Array.isArray(data.users)) {
        console.log('[Login] ✅ Fetched', data.users.length, 'users from', isClientMode ? 'remote server' : 'local server');
        return data.users.map(u => u.username);
      }
    }
  } catch (e) {
    console.warn('[Login] Could not fetch users from DB:', e);
  }
  return [];
}

async function renderUserCards(autoSelectSaved = true) {
  userCards.innerHTML = '';

  const savedUsername = localStorage.getItem('elos_saved_username');

  // 1. جلب كل المستخدمين من قاعدة البيانات (الأساس)
  let allDbUsers = await fetchAllUsers();
  console.log('[Login] DB users:', allDbUsers);

  // 2. جلب المستخدمين الأخيرين من localStorage (للترتيب فقط)
  let recentOrder = [];
  try {
    const stored = localStorage.getItem('elos_recent_users');
    if (stored) {
      recentOrder = JSON.parse(stored);
      if (!Array.isArray(recentOrder)) recentOrder = [];
    }
  } catch (e) {
    recentOrder = [];
  }

  // 3. دمج القائمتين: الأخيرين أولاً (case-insensitive)، ثم الباقي من DB
  let usersToShow = [];

  // تحويل DB users لـ uppercase للمقارنة
  const dbUsersUpper = allDbUsers.map(u => u.toUpperCase());

  // إضافة المستخدمين الأخيرين أولاً (لو موجودين في DB)
  recentOrder.forEach(u => {
    const uUpper = u.toUpperCase();
    const dbIndex = dbUsersUpper.indexOf(uUpper);
    if (dbIndex !== -1) {
      // استخدم الاسم من DB (الصحيح)
      const dbUser = allDbUsers[dbIndex];
      if (!usersToShow.map(x => x.toUpperCase()).includes(uUpper)) {
        usersToShow.push(dbUser);
      }
    }
  });

  // إضافة باقي المستخدمين من DB
  allDbUsers.forEach(u => {
    if (!usersToShow.map(x => x.toUpperCase()).includes(u.toUpperCase())) {
      usersToShow.push(u);
    }
  });

  // أخذ أول 5 فقط
  usersToShow = usersToShow.slice(0, 5);
  console.log('[Login] Users to show:', usersToShow);

  // لو مفيش مستخدمين من DB، استخدم localStorage كـ fallback
  if (usersToShow.length === 0) {
    if (savedUsername) {
      usersToShow = [savedUsername];
    } else if (recentOrder.length > 0) {
      usersToShow = recentOrder.slice(0, 5);
    }
  }

  // If no users at all, show username form directly
  if (usersToShow.length === 0) {
    showOnly('username');
    const usernameField = document.getElementById('usernameField');
    if (usernameField) setTimeout(() => usernameField.focus(), 100);
    return;
  }

  // تحديث recentUsers للاستخدام لاحقاً
  recentUsers = usersToShow;

  // Show picker
  showOnly('picker');

  usersToShow.forEach((username) => {
    if (!username) return;
    const card = document.createElement('div');
    card.className = 'user-card';
    if (savedUsername === username) {
      card.classList.add('selected');
    }
    card.innerHTML = `
      <div class="user-avatar">${getInitials(username)}</div>
      <div class="user-name">${username}</div>
    `;
    card.onclick = () => selectUser(username);
    userCards.appendChild(card);
  });

  // Add "Other User" card
  const otherCard = document.createElement('div');
  otherCard.className = 'user-card other-user';
  otherCard.innerHTML = `
    <div class="user-avatar">+</div>
    <div class="user-name">حساب آخر</div>
  `;
  otherCard.onclick = () => showOnly('username');
  userCards.appendChild(otherCard);

  // If saved username exists, auto-select it (only on initial load, not when
  // the user explicitly asked to switch users via "تغيير المستخدم")
  if (autoSelectSaved && savedUsername && usersToShow.includes(savedUsername)) {
    setTimeout(() => {
      selectUser(savedUsername);
    }, 100);
  }
}

function selectUser(username) {
  selectedUsername = username;
  usernameInput.value = username;
  
  selectedUserAvatar.textContent = getInitials(username);
  selectedUserName.textContent = username;
  
  showOnly('password');
  applyRememberVisibility(username);
  
  setTimeout(() => {
    passwordInput.focus();
  }, 100);
}

function showUserPicker() {
  selectedUsername = '';
  usernameInput.value = '';
  passwordInput.value = '';
  // لا تعمل auto-select لآخر مستخدم — المستخدم طلب يغيّر بنفسه
  renderUserCards(false);
}

// ═══════════════════════════════════════
// FORM SUBMISSION
// ═══════════════════════════════════════
forgotBtn.addEventListener('click', () => {
  forgotModal.classList.add('show');
});

// 🔗 فتح رابط برّه البرنامج.
//    `window.open` في إلكترون بيفتح نافذة تطبيق جديدة — مش المتصفح.
//    الجسر بيوصّل الرابط لـ`shell.openExternal` في الـmain، والحارس في
//    `createLoginWindow` بيمسك أي `window.open` فايت كخط دفاع تاني.
window.openExternalLink = function (url) {
  try {
    if (window.authBridge && typeof window.authBridge.openExternal === 'function') {
      window.authBridge.openExternal(url);
      return;
    }
  } catch (e) {}
  window.open(url);   // الحارس في الـmain هيحوّلها للمتصفح
};

closeModal.addEventListener('click', () => {
  forgotModal.classList.remove('show');
});

closeModalBtn.addEventListener('click', () => {
  forgotModal.classList.remove('show');
});

forgotModal.addEventListener('click', (e) => {
  if (e.target === forgotModal) {
    forgotModal.classList.remove('show');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && forgotModal.classList.contains('show')) {
    forgotModal.classList.remove('show');
  }
});

passwordToggle.addEventListener('click', () => {
  const type = passwordInput.type === 'password' ? 'text' : 'password';
  passwordInput.type = type;
  passwordToggle.innerHTML = type === 'password'
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-7-11-7a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 7 11 7a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
  passwordInput.focus();
});

// ═══════════════════════════════════════════════════════════════════
// 🔢 لوحة الأرقام
// ───────────────────────────────────────────────────────────────────
// كلمة مرور المستخدم بقت 4 أرقام بقرار مقصود، وشاشة اللمس في المحل
// مالهاش كيبورد مريح. اللوحة مقفولة افتراضياً — مين محتاجها بيفتحها
// والاختيار بيتفكر على الجهاز.
// ═══════════════════════════════════════════════════════════════════
(function initKeypad() {
  const KEY = 'elos_login_keypad';
  const pad = document.getElementById('keypad');
  const toggle = document.getElementById('keypadToggle');
  if (!pad || !toggle) return;

  const KEYS = ['1','2','3','4','5','6','7','8','9','مسح','0','⌫'];
  pad.innerHTML = KEYS.map((k) => {
    const kind = (k === 'مسح' || k === '⌫') ? ' keypad-key-alt' : '';
    // 🔴 tabindex="-1" مقصود: اللوحة دي للّمس والماوس. من غيره الـTab
    //    من خانة كلمة المرور بيعدّي على 12 زرار قبل ما يوصل لـ«دخول» —
    //    يعني بنصلّح لمستخدم اللمس ونكسر لمستخدم الكيبورد.
    return '<button type="button" tabindex="-1" class="keypad-key' + kind + '" data-k="' + k + '">' + k + '</button>';
  }).join('');

  function targetField() {
    // الخانة الظاهرة دلوقتي (فورم المستخدم المختار أو فورم الاسم)
    const p1 = document.getElementById('password');
    const p2 = document.getElementById('passwordField');
    const visible = (el) => el && el.offsetParent !== null;
    return visible(p1) ? p1 : (visible(p2) ? p2 : p1);
  }

  pad.addEventListener('click', (e) => {
    const btn = e.target.closest('.keypad-key');
    if (!btn) return;
    const f = targetField();
    if (!f) return;
    const k = btn.dataset.k;
    if (k === 'مسح') f.value = '';
    else if (k === '⌫') f.value = f.value.slice(0, -1);
    else f.value += k;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    f.focus();
  });

  function setOpen(open) {
    pad.hidden = !open;
    toggle.classList.toggle('active', open);
    try { localStorage.setItem(KEY, open ? '1' : '0'); } catch (e) {}
  }

  toggle.addEventListener('click', () => setOpen(pad.hidden));

  let saved = '0';
  try { saved = localStorage.getItem(KEY) || '0'; } catch (e) {}
  setOpen(saved === '1');
})();

let capsLockTimer;
function checkCapsLock(e) {
  clearTimeout(capsLockTimer);
  capsLockTimer = setTimeout(() => {
    if (e.getModifierState && e.getModifierState('CapsLock')) {
      capsWarning.classList.add('show');
    } else {
      capsWarning.classList.remove('show');
    }
  }, 50);
}

passwordInput.addEventListener('keydown', checkCapsLock);
passwordInput.addEventListener('keyup', checkCapsLock);

passwordInput.addEventListener('blur', () => {
  setTimeout(() => {
    capsWarning.classList.remove('show');
  }, 200);
});

passwordInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    form.dispatchEvent(new Event('submit'));
  }
});

btn.addEventListener('click', function(e) {
  const ripple = document.createElement('span');
  ripple.classList.add('btn-ripple');
  const rect = this.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height);
  const x = e.clientX - rect.left - size / 2;
  const y = e.clientY - rect.top - size / 2;
  ripple.style.width = ripple.style.height = size + 'px';
  ripple.style.left = x + 'px';
  ripple.style.top = y + 'px';
  this.appendChild(ripple);
  setTimeout(() => ripple.remove(), 600);
});

form.addEventListener('submit', (e) => {
  e.preventDefault();

  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  if (!username || !password) {
    showError('الرجاء إدخال اسم المستخدم وكلمة المرور');
    return;
  }

  if (!checkRateLimit()) {
    return;
  }

  btn.disabled = true;
  btnText.innerHTML = 'جاري التحقق... <span class="loading-spinner"></span>';
  hideError();
  hideSuccess();
  hideRateLimitWarning();

  // Timeout احتياطي - لو مفيش رد خلال 15 ثانية
  const loginTimeout = setTimeout(() => {
    console.warn('[Login] ⏱️ Login timeout - no response received');
    showError('انتهت مهلة الاتصال. تأكد من تشغيل الخادم وحاول مرة أخرى.');
    btn.disabled = false;
    btnText.textContent = 'دخول';
  }, 15000);

  // حفظ الـ timeout لإلغائه عند النجاح/الفشل
  window._loginTimeout = loginTimeout;

  try {
    if (window.authBridge) {
      window.authBridge.sendLoginAttempt({ username, password });
    } else {
      console.log('login-attempt:' + JSON.stringify({ username, password }));
    }
  } catch (err) {
    clearTimeout(loginTimeout);
    console.error('Login error:', err);
    showError(err.message || 'حدث خطأ في الاتصال');
    btn.disabled = false;
    btnText.textContent = 'دخول';
  }
});

// ═══════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════
// 👤 بريد المحل في شاشة الدخول
// ───────────────────────────────────────────────────────────────────
// 🔴 **الدخول العادي فوق مايتلمسش.** ده مسار إضافي **محتاج نت**، ولو
//    النت فاصل بيقول كده صراحة ويفكّر المستخدم إن الدخول بالاسم شغّال.
//    المحل بيبيع والنت فاصل — ده قرار مقفول في الخطة.
// ═══════════════════════════════════════════════════════════════════
function ownerBase() {
  const isClient = localStorage.getItem('elos_mode') === 'client';
  const ip = localStorage.getItem('elos_server_ip');
  const port = localStorage.getItem('elos_server_port') || '48572';
  return (isClient && ip) ? `http://${ip}:${port}` : 'http://127.0.0.1:48572';
}

async function ownerPost(pathname, payload) {
  const r = await fetch(ownerBase() + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  return r.json();
}

function ownerMsg(id, text, kind) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text || '';
  el.style.color = kind === 'err' ? '#ef4444' : (kind === 'ok' ? '#22c55e' : '');
}

// ── حالة الاتصال ───────────────────────────────────────────────────
// مسار البريد **محتاج نت**. لو النت فاصل بيبقى رمادي من الأول بدل ما
// المستخدم يكتب بياناته ويستنى ويفشل. الدخول بالاسم مايتأثرش خالص.
function syncOwnerOnlineState() {
  const wrap = document.getElementById('ownerLoginWrap');
  const note = document.getElementById('ownerOffline');
  const box = document.getElementById('ownerLoginBox');
  const online = navigator.onLine;
  if (wrap) wrap.classList.toggle('is-offline', !online);
  if (note) note.style.display = online ? 'none' : 'block';
  if (!online && box) box.style.display = 'none';

  // ونفس القاعدة على استرجاع كلمة المرور — بيمشي على البريد برضه
  ['resetSendBtn', 'ownerLoginBtn'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.disabled = !online;
  });
  const lead = document.querySelector('.reset-lead');
  if (lead) lead.style.opacity = online ? '' : '.55';
}

window.addEventListener('online', syncOwnerOnlineState);
window.addEventListener('offline', syncOwnerOnlineState);
syncOwnerOnlineState();

// ── دخول بالبريد ───────────────────────────────────────────────────
window.toggleOwnerLogin = function () {
  if (!navigator.onLine) { syncOwnerOnlineState(); return; }
  const box = document.getElementById('ownerLoginBox');
  if (!box) return;
  const open = box.style.display !== 'none';
  box.style.display = open ? 'none' : 'block';
  if (!open) {
    document.getElementById('ownerEmail')?.focus();
    // الكارت بيفتح تحت الفورم — لازم المستخدم يشوفه، مش يدوّر عليه
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
};

window.doOwnerLogin = async function (pickedUserId) {
  const email = (document.getElementById('ownerEmail').value || '').trim().toLowerCase();
  const pass = document.getElementById('ownerPass').value || '';
  const btn = document.getElementById('ownerLoginBtn');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return ownerMsg('ownerMsg', 'اكتب بريد صحيح', 'err');
  if (!pass) return ownerMsg('ownerMsg', 'اكتب كلمة المرور', 'err');

  btn.disabled = true;
  ownerMsg('ownerMsg', 'بنتأكد من البيانات…');
  try {
    const d = await ownerPost('/auth/owner-login', {
      email, password: pass, userId: pickedUserId || undefined,
    });

    // أكتر من مدير على الجهاز؟ المستخدم يختار — مانختارش نيابة عنه
    if (!d.success && d.needsPick) {
      const list = document.getElementById('ownerPick');
      list.innerHTML = '<div style="margin:8px 0 6px;font-size:13px;opacity:.85;">تدخل بحساب مين؟</div>' +
        d.admins.map(a => `<button type="button" class="owner-pick-btn" onclick="doOwnerLogin(${a.id})">${a.displayName || a.username}</button>`).join('');
      list.style.display = 'block';
      ownerMsg('ownerMsg', '');
      btn.disabled = false;
      return;
    }

    if (!d.success) { ownerMsg('ownerMsg', d.error || 'ما نفعش', 'err'); btn.disabled = false; return; }

    ownerMsg('ownerMsg', '✓ تمام، بندخّلك…', 'ok');
    // الجلسة اتعملت في السيرفر خلاص — الرسالة دي بتقفل النافذة بس
    console.log('owner-login-ok:' + JSON.stringify({ sessionId: d.sessionId, user: d.user }));
  } catch (e) {
    ownerMsg('ownerMsg', 'مافيش اتصال. الدخول بالاسم وكلمة المرور فوق شغّال عادي.', 'err');
    btn.disabled = false;
  }
};

// ── استرجاع كلمة مرور المدير ───────────────────────────────────────
let _ownerTicket = null;

window.ownerResetRequest = async function () {
  const email = (document.getElementById('resetEmail').value || '').trim().toLowerCase();
  const btn = document.getElementById('resetSendBtn');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return ownerMsg('resetMsg', 'اكتب بريد صحيح', 'err');
  btn.disabled = true;
  ownerMsg('resetMsg', 'بنبعت الكود…');
  try {
    const d = await ownerPost('/auth/owner-reset/request', { email });
    // ⚠️ الرسالة محايدة بقصد — مابتقولش إن البريد مسجّل ولا لأ
    ownerMsg('resetMsg', d.message || 'لو البريد ده مسجّل عندنا، هيوصله كود خلال دقايق.', 'ok');
    document.getElementById('resetStep2').style.display = 'block';
    document.getElementById('resetCode').focus();
  } catch (e) {
    ownerMsg('resetMsg', 'مافيش اتصال بالإنترنت.', 'err');
  } finally { btn.disabled = false; }
};

window.ownerResetVerify = async function () {
  const email = (document.getElementById('resetEmail').value || '').trim().toLowerCase();
  const code = (document.getElementById('resetCode').value || '').trim();
  if (!/^\d{6}$/.test(code)) return ownerMsg('resetMsg', 'الكود 6 أرقام', 'err');
  ownerMsg('resetMsg', 'بنتأكد من الكود…');
  try {
    const d = await ownerPost('/auth/owner-reset/verify', { email, code });
    if (!d.success) {
      const extra = (d.attemptsLeft != null) ? ` (باقي ${d.attemptsLeft} محاولات)` : '';
      return ownerMsg('resetMsg', (d.error || 'الكود مش مظبوط') + extra, 'err');
    }
    _ownerTicket = d.ticket;
    const sel = document.getElementById('resetUser');
    sel.innerHTML = d.admins.map(a => `<option value="${a.id}">${a.displayName || a.username}</option>`).join('');
    document.getElementById('resetStep3').style.display = 'block';
    ownerMsg('resetMsg', 'اتأكدنا منك. اختار الحساب وحط كلمة مرور جديدة.', 'ok');
  } catch (e) {
    ownerMsg('resetMsg', 'مافيش اتصال بالإنترنت.', 'err');
  }
};

window.ownerResetApply = async function () {
  const p1 = document.getElementById('resetPass').value || '';
  const p2 = document.getElementById('resetPass2').value || '';
  const userId = document.getElementById('resetUser').value;
  if (p1.length < 8 || !/[a-zA-Z]/.test(p1) || !/[0-9]/.test(p1)) {
    return ownerMsg('resetMsg', 'كلمة المرور: 8 أحرف على الأقل وفيها حرف ورقم', 'err');
  }
  if (p1 !== p2) return ownerMsg('resetMsg', 'تأكيد كلمة المرور مش مطابق', 'err');
  ownerMsg('resetMsg', 'بنغيّر كلمة المرور…');
  try {
    const d = await ownerPost('/auth/owner-reset/apply', {
      ticket: _ownerTicket, userId, newPassword: p1,
    });
    if (!d.success) return ownerMsg('resetMsg', d.error || 'ما نفعش', 'err');
    ownerMsg('resetMsg', `✓ اتغيّرت. ادخل بـ «${d.username}» وكلمة المرور الجديدة.`, 'ok');
    _ownerTicket = null;
    setTimeout(() => { document.getElementById('forgotModal').classList.remove('show'); }, 2500);
  } catch (e) {
    ownerMsg('resetMsg', 'مافيش اتصال بالإنترنت.', 'err');
  }
};

// LOGIN SUCCESS/ERROR HANDLERS
// ═══════════════════════════════════════
function handleLoginSuccess(data) {
  // إلغاء الـ timeout
  if (window._loginTimeout) {
    clearTimeout(window._loginTimeout);
    window._loginTimeout = null;
  }

  const currentUser = usernameInput.value.trim();

  if (data && data.sessionId) {
    localStorage.setItem('sessionId', data.sessionId);
    if (data.user) {
      localStorage.setItem('currentUser', JSON.stringify(data.user));
    }
  }

  loginAttempts = [];
  try {
    localStorage.removeItem('elos_login_attempts');
  } catch (e) {}

  try {
    let list = recentUsers || [];
    if (!Array.isArray(list)) list = [];
    list = list.filter((u) => u !== currentUser);
    list.unshift(currentUser);
    list = list.slice(0, 5);
    recentUsers = list;
    localStorage.setItem('elos_recent_users', JSON.stringify(list));
  } catch (e) {
    console.error('Failed to update recent users', e);
  }

  // 🔑 دلوقتي عرفنا الدور — نفتكره عشان الشاشة الجاية تعرف تقرر قبل الدخول
  const _role = (data && data.user && data.user.role) || '';
  rememberRole(currentUser, _role);

  if (rememberCheckbox.checked) {
    localStorage.setItem('elos_saved_username', currentUser);

    // 🔴 كلمة المرور بتتحفظ **للمدير بس**.
    //    الحفظ ده بيخلّي الخانة تيجي مليانة، يعني أي حد بيقف قدام الماكينة
    //    بيبقى على بُعد ضغطة Enter من إنه يدخل باسم آخر واحد. على ماكينة
    //    كاشير مشتركة ده مش موضوع أمان مجرّد — ده **نسبة الحركة**:
    //    مين فتح الشفت، مين قفل الدرج، الزيادة والعجز على مين، وعمولة
    //    البيع لمين. فالراحة دي للمدير على جهازه، مش للكاشير.
    try {
      if (isAdminRole(_role)) {
        const _pw = passwordInput.value || '';
        if (_pw) localStorage.setItem('elos_saved_pw', btoa(encodeURIComponent(_pw)));
      } else {
        localStorage.removeItem('elos_saved_pw');
      }
    } catch (e) {}
  } else {
    localStorage.removeItem('elos_saved_username');
    localStorage.removeItem('elos_saved_pw');
  }

  // 📡 إبلاغ السيرفر إن النسخة شغّالة (fire-and-forget — مايعطّلش الدخول)
  try {
    if (window.authBridge && typeof window.authBridge.deviceCheckin === 'function') {
      window.authBridge.deviceCheckin();
    }
  } catch (e) {}

  showSuccess('✓ تم التسجيل بنجاح! جاري التحويل...');
  btnText.textContent = '✓ تم! جاري التحويل...';
  console.log('✅ Login successful');
}

function handleLoginError(data) {
  // إلغاء الـ timeout
  if (window._loginTimeout) {
    clearTimeout(window._loginTimeout);
    window._loginTimeout = null;
  }

  addLoginAttempt();
  showError(data?.error || 'فشل تسجيل الدخول');
  // إرجاع الزر الأول (password form)
  btn.disabled = false;
  btnText.textContent = 'دخول';
  // إرجاع الزر الثاني (username form) - مهم!
  if (btn2) btn2.disabled = false;
  if (btnText2) btnText2.textContent = 'دخول';
}

if (window.authBridge) {
  window.authBridge.onLoginSuccess(handleLoginSuccess);
  window.authBridge.onLoginError(handleLoginError);
  console.log('[Auth] ✅ Using secure IPC for authentication');
}

window.addEventListener('message', (event) => {
  if (event.data.type === 'login-success') {
    handleLoginSuccess(event.data);
  } else if (event.data.type === 'login-error') {
    handleLoginError(event.data);
  }
});

function showError(msg) {
  error.textContent = msg;
  error.classList.add('show');
  error.style.animation = 'none';
  setTimeout(() => {
    error.style.animation = 'shake 0.4s ease-in-out';
  }, 10);
  setTimeout(() => {
    hideError();
  }, 5000);
}

function hideError() {
  error.classList.remove('show');
}

function showSuccess(msg) {
  success.textContent = msg;
  success.classList.add('show');
}

function hideSuccess() {
  success.classList.remove('show');
}

// ═══════════════════════════════════════
// USERNAME FORM HANDLERS
// ═══════════════════════════════════════
const usernameField = document.getElementById('usernameField');
const passwordField = document.getElementById('passwordField');
const passwordToggle2 = document.getElementById('passwordToggle2');
const capsWarning2 = document.getElementById('capsWarning2');
const remember2 = document.getElementById('remember2');
const forgotBtn2 = document.getElementById('forgotBtn2');
const btn2 = document.getElementById('btn2');
const btnText2 = document.getElementById('btnText2');

if (usernameForm && usernameField && passwordField) {
  if (passwordToggle2) {
    passwordToggle2.addEventListener('click', () => {
      const type = passwordField.type === 'password' ? 'text' : 'password';
      passwordField.type = type;
      passwordToggle2.innerHTML = type === 'password'
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-7-11-7a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 7 11 7a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
      passwordField.focus();
    });
  }

  if (capsWarning2) {
    let capsLockTimer2;
    function checkCapsLock2(e) {
      clearTimeout(capsLockTimer2);
      capsLockTimer2 = setTimeout(() => {
        if (e.getModifierState && e.getModifierState('CapsLock')) {
          capsWarning2.classList.add('show');
        } else {
          capsWarning2.classList.remove('show');
        }
      }, 50);
    }
    passwordField.addEventListener('keydown', checkCapsLock2);
    passwordField.addEventListener('keyup', checkCapsLock2);
    passwordField.addEventListener('blur', () => {
      setTimeout(() => capsWarning2.classList.remove('show'), 200);
    });
  }

  if (forgotBtn2) {
    forgotBtn2.addEventListener('click', () => {
      forgotModal.classList.add('show');
    });
  }

  usernameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const username = usernameField.value.trim();
    const pwd = passwordField.value;

    if (!username || !pwd) {
      showError('الرجاء إدخال اسم المستخدم وكلمة المرور');
      return;
    }

    if (!checkRateLimit()) {
      return;
    }

    if (btn2) btn2.disabled = true;
    if (btnText2) btnText2.innerHTML = 'جاري التحقق... <span class="loading-spinner"></span>';
    hideError();
    hideSuccess();
    hideRateLimitWarning();

    usernameInput.value = username;
    passwordInput.value = pwd;

    if (remember2) {
      rememberCheckbox.checked = remember2.checked;
    }

    // Timeout احتياطي - لو مفيش رد خلال 15 ثانية
    const loginTimeout = setTimeout(() => {
      console.warn('[Login] ⏱️ Login timeout - no response received');
      showError('انتهت مهلة الاتصال. تأكد من تشغيل الخادم وحاول مرة أخرى.');
      if (btn2) btn2.disabled = false;
      if (btnText2) btnText2.textContent = 'دخول';
    }, 15000);

    // حفظ الـ timeout لإلغائه عند النجاح/الفشل
    window._loginTimeout = loginTimeout;

    try {
      if (window.authBridge) {
        window.authBridge.sendLoginAttempt({ username, password: pwd });
      } else {
        console.log('login-attempt:' + JSON.stringify({ username, password: pwd }));
      }
    } catch (err) {
      clearTimeout(loginTimeout);
      console.error('Login error:', err);
      showError(err.message || 'حدث خطأ في الاتصال');
      if (btn2) btn2.disabled = false;
      if (btnText2) btnText2.textContent = 'دخول';
    }
  });

  usernameField.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      passwordField.focus();
    }
  });

  passwordField.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      usernameForm.dispatchEvent(new Event('submit'));
    }
  });
}

// 🔁 استرجاع "تذكرني": لو فيه اسم مستخدم محفوظ، نفعّل البوكس عشان يفضل متذكِّر
// (من غير ده البوكس بيفضل فاضي وأول دخول جديد بيمسح الاسم المحفوظ)
(function restoreRememberState() {
  try {
    if (localStorage.getItem('elos_saved_username')) {
      if (rememberCheckbox) rememberCheckbox.checked = true;
      const r2 = document.getElementById('remember2');
      if (r2) r2.checked = true;
      // ملء الباسورد المحفوظ — **للمدير المعروف بس**.
      // لو الدور مش معروف لسه (أول دخول للمستخدم ده على الجهاز) بنعتبره
      // كاشير: الافتراضي الآمن هو اللي مايملاش الخانة.
      const _savedUser = localStorage.getItem('elos_saved_username') || '';
      const enc = isAdminRole(roleOf(_savedUser)) ? localStorage.getItem('elos_saved_pw') : null;
      if (!enc) { try { localStorage.removeItem('elos_saved_pw'); } catch (e) {} }
      if (enc) {
        let pw = '';
        try { pw = decodeURIComponent(atob(enc)); } catch (e) { pw = ''; }
        if (pw) {
          const p1 = document.getElementById('password');
          const p2 = document.getElementById('passwordField');
          if (p1) p1.value = pw;
          if (p2) p2.value = pw;
        }
      }
    }
  } catch (e) {}
})();

// Initialize on load
renderUserCards();

