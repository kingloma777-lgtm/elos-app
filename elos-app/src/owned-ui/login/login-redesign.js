'use strict';
/* إعادة تصميم شاشة الدخول — طبقة عرض مملوكة تُحقن من main.js وقت تقديم
   /login.html فقط؛ ملف البائع src/renderer/login.html لا يُلمس على القرص.
   هذه الطبقة تعيد ترتيب العرض وتُلبس نفس العقد DOM ثوب تيمو فقط:
   لا معرّف يُبدَّل، لا معالج يُستبدل، لا تحقق/مصادقة/IPC/API/جلسة/ترخيص
   يُمسّ. نقل عقدة DOM يحفظ معالجاتها المربوطة ومراجع سكربتات البائع لها.
   لا صوت في سكربتات الدخول أصلًا (فُحصت: لا Audio/ملفات صوت/تنبيه صوتي)،
   فلا صوت يُضاف ولا مشغّل جديد يُخترع — التغذية البصرية وحدها تُقدَّم
   عند نفس أحداث الرسائل القائمة. */
(function () {
  /* جرد عناصر login.html كاملًا — عقد التكافؤ الذي يحرسه الاختبار:
     كل معرّف هنا يجب أن يبقى موجودًا مرة واحدة بعد إعادة الترتيب. */
  const ELEMENT_IDS = [
    'authSub', 'updateChip', 'error', 'success', 'rateLimitWarning',
    'rateLimitTimer', 'userPicker', 'userCards', 'usernameForm',
    'usernameField', 'passwordField', 'passwordToggle2', 'capsWarning2',
    'rememberWrap2', 'remember2', 'forgotBtn2', 'btn2', 'btnText2',
    'form', 'selectedUserDisplay', 'selectedUserAvatar', 'selectedUserName',
    'changeUserLink', 'keypadToggle', 'password', 'passwordToggle',
    'capsWarning', 'keypad', 'rememberWrap', 'remember', 'forgotBtn',
    'btn', 'btnText', 'ownerLoginWrap', 'ownerOffline', 'ownerLoginBox',
    'ownerEmail', 'ownerPass', 'ownerPick', 'ownerLoginBtn', 'ownerMsg',
    'username', 'connectionStatus', 'connectionText', 'appVersion',
    'themeToggleFooter', 'themeIconFooter', 'themeTextFooter', 'helpLink',
    'btnMinHeader', 'btnCloseHeader', 'updateOverlay', 'updateOverlayNotes',
    'updateOverlayBtn', 'forgotModal', 'closeModal', 'resetEmail',
    'resetSendBtn', 'resetStep2', 'resetCode', 'resetStep3', 'resetUser',
    'resetPass', 'resetPass2', 'resetMsg', 'closeModalBtn',
  ];

  /* خط Tajawal المحلي المملوك (src/assets/fonts) — نفس مسار الخطوط
     المسموح أصلًا في main.js. العناوين تطلب Kufi أولًا إن توفّر على
     الجهاز، وتسقط إلى Tajawal العريض حيث لا يتوفر (ويندوز غالبًا). */
  const FONT_FACES = [400, 500, 700, 800, 900].map((w) =>
    '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-arabic-'
    + w + '.woff2\') format(\'woff2\');}'
    + '@font-face{font-family:\'Tajawal\';font-style:normal;font-weight:' + w
    + ';font-display:swap;src:url(\'app://elos/assets/fonts/tajawal-latin-'
    + w + '.woff2\') format(\'woff2\');unicode-range:U+0000-00FF,U+2000-206F;}'
  ).join('\n');

  const CSS = FONT_FACES + `
html.temo-login-redesign{
  --tlr-green:#0a2e2a; --tlr-green-2:#0e3d37; --tlr-ink:#0a1215;
  --tlr-cream:#f6f2ea; --tlr-gold:#d7a13c; --tlr-gold-soft:#f3e3bd;
  --tlr-card:#ffffff; --tlr-card-2:#fbf8f1; --tlr-text:#17302b;
  --tlr-muted:#687a72; --tlr-line:#e4ddd0; --tlr-field:#fdfbf7;
  --tlr-danger:#9b2c24; --tlr-danger-bg:#fdf0ee; --tlr-danger-line:#ecc3bd;
  --tlr-ok:#176b4d; --tlr-ok-bg:#eaf5ef; --tlr-ok-line:#bfe0cf;
  --tlr-shadow:0 24px 60px rgba(10,46,42,.22),0 4px 14px rgba(10,46,42,.10);
  --tlr-body:'Tajawal','Segoe UI',system-ui,sans-serif;
  --tlr-head:'Noto Kufi Arabic','Tajawal','Segoe UI',system-ui,sans-serif;
}
html.temo-login-redesign[data-theme="dark"]{
  --tlr-card:#10241f; --tlr-card-2:#0c1d19; --tlr-text:#f1ead9;
  --tlr-muted:#a7b8ae; --tlr-line:#29463e; --tlr-field:#0a1a16;
  --tlr-danger:#f0b3ab; --tlr-danger-bg:#3a1d1a; --tlr-danger-line:#6b3730;
  --tlr-ok:#9fd8bb; --tlr-ok-bg:#143327; --tlr-ok-line:#2c5c46;
  --tlr-shadow:0 24px 60px rgba(0,0,0,.5),0 4px 14px rgba(0,0,0,.35);
}
html.temo-login-redesign body{
  font-family:var(--tlr-body); background:var(--tlr-cream); color:var(--tlr-text);
}
html.temo-login-redesign[data-theme="dark"] body{background:#071512}

/* ── الهيكل الجديد: شريط هوية علوي، بطاقة متداخلة، شريط سفلي ──
   (الأصل لوحتان جانبيتان؛ هنا لا شريط جانبي إطلاقًا) */
html.temo-login-redesign .login-page{
  display:flex; flex-direction:column; align-items:stretch;
  height:100%; width:100%; overflow-y:auto; overflow-x:hidden;
  background:
    radial-gradient(720px 300px at 85% -60px,rgba(215,161,60,.20),transparent 60%),
    radial-gradient(640px 320px at 8% 0,rgba(23,107,77,.35),transparent 62%),
    linear-gradient(180deg,var(--tlr-green) 0,var(--tlr-green-2) 248px,transparent 248px),
    var(--tlr-cream);
}
html.temo-login-redesign[data-theme="dark"] .login-page{
  background:
    radial-gradient(720px 300px at 85% -60px,rgba(215,161,60,.16),transparent 60%),
    radial-gradient(640px 320px at 8% 0,rgba(23,107,77,.30),transparent 62%),
    linear-gradient(180deg,var(--tlr-green) 0,#0a2723 248px,transparent 248px),
    #071512;
}
html.temo-login-redesign .drag-strip{height:40px;z-index:6}

/* شريط الهوية العلوي (لوحة البراند نفسها، بمكان ووظيفة عرض جديدين) */
html.temo-login-redesign .brand-panel{
  order:1; position:relative; display:flex; flex-direction:column;
  align-items:center; justify-content:flex-start; flex:none;
  min-height:248px; padding:34px 24px 84px; background:transparent;
  color:var(--tlr-cream); overflow:visible;
}
html.temo-login-redesign .brand-panel::before{display:none}
html.temo-login-redesign .tlr-hero-art{
  position:absolute; inset:0; pointer-events:none; opacity:.5;
  background:
    radial-gradient(circle at 12% 78%,transparent 0 54px,rgba(215,161,60,.28) 55px 56px,transparent 57px),
    radial-gradient(circle at 88% 22%,transparent 0 74px,rgba(246,242,234,.14) 75px 76px,transparent 77px),
    radial-gradient(circle at 78% 88%,rgba(215,161,60,.5) 0 2px,transparent 3px),
    radial-gradient(circle at 20% 24%,rgba(246,242,234,.55) 0 2px,transparent 3px);
}
html.temo-login-redesign .brand-top{
  position:absolute; top:16px; left:18px; z-index:3; -webkit-app-region:no-drag;
}
html.temo-login-redesign .brand-status{
  display:inline-flex; align-items:center; gap:7px; padding:5px 12px;
  border:1px solid rgba(246,242,234,.28); border-radius:999px;
  background:rgba(246,242,234,.08); color:var(--tlr-cream);
  font-size:.72rem; font-weight:700; backdrop-filter:blur(4px);
}
html.temo-login-redesign .brand-status .dot{
  width:8px;height:8px;border-radius:50%;background:#3ecf8e;
  box-shadow:0 0 0 3px rgba(62,207,142,.22);
}
html.temo-login-redesign .brand-status .dot.offline{
  background:var(--tlr-gold);box-shadow:0 0 0 3px rgba(215,161,60,.25);
}
html.temo-login-redesign .brand-center{
  position:relative; z-index:2; display:flex; flex-direction:column;
  align-items:center; text-align:center; flex:none;
  animation:tlr-rise .55s ease both;
}
html.temo-login-redesign .brand-mark{
  width:66px;height:66px;margin:0 0 10px;display:flex;align-items:center;
  justify-content:center;border-radius:20px;background:rgba(246,242,234,.07);
  border:1px solid rgba(215,161,60,.55);
  box-shadow:0 10px 26px rgba(0,0,0,.28),inset 0 0 0 4px rgba(215,161,60,.10);
}
html.temo-login-redesign .brand-mark img{width:44px;height:44px;object-fit:contain}
html.temo-login-redesign .brand-name{
  font-family:var(--tlr-head); font-size:2.15rem; font-weight:800;
  line-height:1.15; letter-spacing:0; color:var(--tlr-cream);
}
html.temo-login-redesign .brand-product{
  margin-top:1px; font-size:.7rem; font-weight:700; letter-spacing:.34em;
  text-transform:uppercase; color:var(--tlr-gold);
}
html.temo-login-redesign .brand-line{
  max-width:520px; margin:9px auto 0; font-size:.86rem; line-height:1.9;
  color:rgba(246,242,234,.82);
}

/* بطاقة الدخول المتداخلة فوق حدّ الشريط العلوي */
html.temo-login-redesign .auth-panel{
  order:2; position:relative; z-index:4; flex:none; align-self:center;
  width:min(540px,calc(100vw - 40px)); margin:-72px auto 0;
  padding:30px 40px 28px; overflow:visible; background:var(--tlr-card);
  border:1px solid var(--tlr-line); border-radius:26px;
  box-shadow:var(--tlr-shadow); animation:tlr-card-in .5s ease both;
}
html.temo-login-redesign .auth-panel::before{
  content:""; position:absolute; top:0; right:44px; left:44px; height:4px;
  border-radius:0 0 6px 6px;
  background:linear-gradient(90deg,transparent,var(--tlr-gold),transparent);
}
html.temo-login-redesign .auth-panel-inner{width:100%;max-width:none;-webkit-app-region:no-drag}
html.temo-login-redesign .auth-head{margin:2px 0 18px;text-align:center}
html.temo-login-redesign .auth-title{
  margin:0 0 5px; font-family:var(--tlr-head); font-size:1.85rem;
  font-weight:800; line-height:1.3; color:var(--tlr-text);
}
html.temo-login-redesign .auth-sub{margin:0;font-size:.92rem;color:var(--tlr-muted)}
html.temo-login-redesign .auth-head::after{
  content:""; display:block; width:46px; height:3px; margin:13px auto 0;
  border-radius:3px; background:var(--tlr-gold);
}

/* الشريط السفلي: الإصدار والثيم والمساعدة (عقدة brand-bottom نفسها) */
html.temo-login-redesign .brand-bottom{
  order:3; flex:none; margin-top:auto; display:flex; align-items:center;
  justify-content:space-between; gap:12px; padding:16px 26px 18px;
  font-size:.78rem; color:var(--tlr-muted);
}
html.temo-login-redesign .brand-version{white-space:nowrap;font-weight:600}
html.temo-login-redesign .brand-links{display:flex;align-items:center;gap:8px;-webkit-app-region:no-drag}
html.temo-login-redesign .brand-link{
  display:inline-flex;align-items:center;gap:6px;padding:7px 14px;
  border:1px solid var(--tlr-line);border-radius:999px;background:var(--tlr-card);
  color:var(--tlr-text);font-family:var(--tlr-head);font-size:.78rem;font-weight:700;
  cursor:pointer;transition:border-color .18s,color .18s,transform .18s,box-shadow .18s;
}
html.temo-login-redesign .brand-link:hover{
  border-color:var(--tlr-gold);color:var(--tlr-green);transform:translateY(-1px);
  box-shadow:0 6px 14px rgba(10,46,42,.12);
}
html.temo-login-redesign[data-theme="dark"] .brand-link:hover{color:var(--tlr-gold)}
html.temo-login-redesign .tlr-btn-icon{display:inline-flex;flex:none}
html.temo-login-redesign .tlr-btn-icon svg{width:16px;height:16px}

/* أزرار النافذة فوق الشريط الأخضر */
html.temo-login-redesign .win-controls{
  position:absolute;top:12px;right:14px;left:auto;display:flex;gap:4px;
  direction:ltr;z-index:30;-webkit-app-region:no-drag;
}
html.temo-login-redesign .win-btn{
  display:flex;align-items:center;justify-content:center;width:38px;height:30px;
  border:1px solid rgba(246,242,234,.20);border-radius:9px;
  background:rgba(246,242,234,.07);color:var(--tlr-cream);cursor:pointer;
  transition:background .18s,color .18s,transform .18s;
}
html.temo-login-redesign .win-btn svg{width:15px;height:15px;stroke:currentColor;stroke-width:1.8;fill:none}
html.temo-login-redesign .win-btn:hover{background:rgba(246,242,234,.18);color:#fff;transform:translateY(-1px)}
html.temo-login-redesign .win-btn.close:hover{background:#b3402f;color:#fff;border-color:#b3402f}

/* ── التغذية الراجعة: خطأ/نجاح/تحديث/حدّ محاولات ── */
html.temo-login-redesign .tlr-feedback{display:flex;flex-direction:column;gap:10px}
html.temo-login-redesign .tlr-feedback:empty{display:none}
html.temo-login-redesign .error-message,
html.temo-login-redesign .success-message,
html.temo-login-redesign .update-chip{display:none}
html.temo-login-redesign .error-message.show,
html.temo-login-redesign .success-message.show{
  display:flex;align-items:center;gap:10px;padding:12px 15px;border-radius:14px;
  font-size:.9rem;font-weight:700;line-height:1.7;animation:tlr-feedback-in .32s ease both;
}
html.temo-login-redesign .error-message{
  background:var(--tlr-danger-bg);border:1px solid var(--tlr-danger-line);color:var(--tlr-danger);
}
html.temo-login-redesign .error-message::before{
  content:"!";flex:none;display:flex;align-items:center;justify-content:center;
  width:22px;height:22px;border-radius:50%;background:var(--tlr-danger);
  color:#fff;font-family:var(--tlr-head);font-size:.8rem;font-weight:800;
}
html.temo-login-redesign[data-theme="dark"] .error-message::before{color:#2a100d}
html.temo-login-redesign .success-message{
  background:var(--tlr-ok-bg);border:1px solid var(--tlr-ok-line);color:var(--tlr-ok);
}
html.temo-login-redesign .success-message::before{
  content:"✓";flex:none;display:flex;align-items:center;justify-content:center;
  width:22px;height:22px;border-radius:50%;background:var(--tlr-ok);
  color:#fff;font-size:.78rem;font-weight:800;
}
html.temo-login-redesign .update-chip{
  align-items:center;gap:9px;padding:11px 15px;border-radius:14px;cursor:pointer;
  background:var(--tlr-gold-soft);border:1px solid var(--tlr-gold);color:#6d4c0d;
  font-size:.88rem;font-weight:700;animation:tlr-feedback-in .32s ease both;
}
html.temo-login-redesign .update-chip svg{width:16px;height:16px;flex:none}
html.temo-login-redesign .rate-limit-warning{display:none}
html.temo-login-redesign .rate-limit-warning.show{
  display:block;padding:16px;border-radius:16px;text-align:center;
  background:var(--tlr-danger-bg);border:1px dashed var(--tlr-danger-line);
  color:var(--tlr-danger);font-family:var(--tlr-head);font-weight:800;
  animation:tlr-feedback-in .32s ease both;
}
html.temo-login-redesign .rate-limit-warning .timer{
  font-size:1.7rem;line-height:1.4;letter-spacing:.08em;direction:ltr;
}
html.temo-login-redesign .rate-limit-hint{font-family:var(--tlr-body);font-weight:600;opacity:.85}

/* ── اختيار المستخدم ── */
html.temo-login-redesign .user-picker{margin-top:4px}
html.temo-login-redesign .user-picker.hidden{display:none}
html.temo-login-redesign .picker-title{
  display:flex;align-items:center;gap:8px;margin-bottom:12px;
  font-family:var(--tlr-head);font-size:.95rem;font-weight:800;color:var(--tlr-text);
}
html.temo-login-redesign .picker-title .tlr-btn-icon{color:var(--tlr-gold)}
html.temo-login-redesign .user-cards{display:grid;grid-template-columns:1fr 1fr;gap:11px}
html.temo-login-redesign .user-card{
  display:flex;align-items:center;gap:12px;padding:13px 15px;cursor:pointer;
  background:var(--tlr-card-2);border:1.5px solid var(--tlr-line);border-radius:16px;
  transition:border-color .18s,transform .18s,box-shadow .18s,background .18s;
  animation:tlr-rise .4s ease both;
}
html.temo-login-redesign .user-card:hover{
  border-color:var(--tlr-gold);transform:translateY(-2px);
  box-shadow:0 10px 20px rgba(10,46,42,.12);
}
html.temo-login-redesign .user-card.selected,
html.temo-login-redesign .user-card.keyboard-focus{
  border-color:var(--tlr-green);background:var(--tlr-ok-bg);
  box-shadow:0 0 0 3px rgba(215,161,60,.28);
}
html.temo-login-redesign[data-theme="dark"] .user-card.selected,
html.temo-login-redesign[data-theme="dark"] .user-card.keyboard-focus{border-color:var(--tlr-gold)}
html.temo-login-redesign .user-avatar{
  flex:none;display:flex;align-items:center;justify-content:center;
  width:44px;height:44px;border-radius:14px;background:var(--tlr-green);
  color:var(--tlr-gold);font-family:var(--tlr-head);font-weight:800;font-size:.95rem;
}
html.temo-login-redesign .user-card.other-user{border-style:dashed;background:transparent}
html.temo-login-redesign .user-card.other-user .user-avatar{
  background:var(--tlr-gold-soft);color:#8a5f10;font-size:1.25rem;
}
html.temo-login-redesign .user-name{font-weight:800;font-size:.95rem;color:var(--tlr-text);word-break:break-word}
html.temo-login-redesign .user-last-login{display:none}

/* ── النماذج والحقول ── */
html.temo-login-redesign .password-form,
html.temo-login-redesign .username-form{display:none}
html.temo-login-redesign .password-form.show,
html.temo-login-redesign .username-form.show{
  display:flex;flex-direction:column;animation:tlr-rise .38s ease both;
}
html.temo-login-redesign .user-chip{
  display:flex;align-items:center;gap:12px;margin-bottom:18px;padding:12px 16px;
  border-radius:16px;color:var(--tlr-cream);
  background:linear-gradient(120deg,var(--tlr-green),var(--tlr-green-2));
  border:1px solid rgba(215,161,60,.45);
  box-shadow:0 10px 22px rgba(10,46,42,.22);
}
html.temo-login-redesign .user-chip-avatar{
  flex:none;display:flex;align-items:center;justify-content:center;
  width:42px;height:42px;border-radius:13px;background:rgba(215,161,60,.18);
  border:1px solid rgba(215,161,60,.6);color:var(--tlr-gold);
  font-family:var(--tlr-head);font-weight:800;
}
html.temo-login-redesign .user-chip-name{flex:1;font-family:var(--tlr-head);font-weight:800;font-size:1.02rem}
html.temo-login-redesign .user-chip .link-btn{color:var(--tlr-gold)}
html.temo-login-redesign .field{margin-bottom:15px}
html.temo-login-redesign .field-label-row{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
}
html.temo-login-redesign .field-label{
  display:block;margin-bottom:7px;font-family:var(--tlr-head);
  font-size:.82rem;font-weight:800;color:var(--tlr-text);
}
html.temo-login-redesign .field-box{
  position:relative;display:flex;align-items:center;gap:10px;height:56px;
  padding:0 14px;background:var(--tlr-field);
  border:1.5px solid var(--tlr-line);border-radius:16px;
  transition:border-color .18s,box-shadow .18s,background .18s;
}
html.temo-login-redesign .field-box:hover{border-color:var(--tlr-gold)}
html.temo-login-redesign .field-box:focus-within{
  border-color:var(--tlr-green);background:var(--tlr-card);
  box-shadow:0 0 0 4px rgba(215,161,60,.25);
}
html.temo-login-redesign[data-theme="dark"] .field-box:focus-within{border-color:var(--tlr-gold)}
html.temo-login-redesign[data-theme] .field-box input{
  flex:1;min-width:0;height:100%;padding:0;outline:0;
  border:0 !important;background:transparent !important;box-shadow:none !important;
  color:var(--tlr-text) !important;font-family:var(--tlr-body);font-size:1rem;font-weight:600;
}
html.temo-login-redesign .field-box input::placeholder{color:var(--tlr-muted);opacity:.75;font-weight:500}
html.temo-login-redesign .field-icon,
html.temo-login-redesign .field-action{
  flex:none;display:flex;align-items:center;justify-content:center;
  width:34px;height:34px;border-radius:11px;border:0;padding:0;
  background:var(--tlr-gold-soft);color:#8a5f10;
}
html.temo-login-redesign[data-theme="dark"] .field-icon,
html.temo-login-redesign[data-theme="dark"] .field-action{background:rgba(215,161,60,.16);color:var(--tlr-gold)}
html.temo-login-redesign .field-icon svg,
html.temo-login-redesign .field-action svg{width:18px;height:18px}
html.temo-login-redesign .field-action{cursor:pointer;background:transparent;color:var(--tlr-muted);transition:color .18s,background .18s}
html.temo-login-redesign .field-action:hover{color:var(--tlr-green);background:var(--tlr-gold-soft)}
html.temo-login-redesign[data-theme="dark"] .field-action:hover{color:var(--tlr-gold);background:rgba(215,161,60,.16)}
html.temo-login-redesign .caps-warning{
  display:none;position:absolute;top:-10px;inset-inline-start:14px;
  padding:2px 9px;border-radius:999px;background:var(--tlr-gold);color:#3d2a05;
  font-size:10px;font-weight:800;letter-spacing:.05em;z-index:2;
}
html.temo-login-redesign .caps-warning.show{display:block;animation:tlr-feedback-in .25s ease both}
html.temo-login-redesign .field-meta{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  margin:1px 0 18px;font-size:.85rem;
}
html.temo-login-redesign .field-meta .link-btn{order:1}
html.temo-login-redesign .field-meta .remember{order:2}
html.temo-login-redesign .remember{
  display:inline-flex;align-items:center;gap:8px;color:var(--tlr-muted);
  cursor:pointer;user-select:none;font-weight:600;
}
html.temo-login-redesign .remember input{
  width:18px;height:18px;margin:0;accent-color:var(--tlr-green);cursor:pointer;
}
html.temo-login-redesign .link-btn{
  display:inline-flex;align-items:center;gap:6px;background:none;border:0;padding:2px 0;
  color:#9a6a14;font-family:var(--tlr-head);font-size:.83rem;font-weight:800;
  cursor:pointer;text-decoration:none;transition:color .18s;
}
html.temo-login-redesign[data-theme="dark"] .link-btn{color:var(--tlr-gold)}
html.temo-login-redesign .link-btn:hover{color:var(--tlr-green);text-decoration:underline;text-underline-offset:3px}
html.temo-login-redesign[data-theme="dark"] .link-btn:hover{color:var(--tlr-cream)}
html.temo-login-redesign .link-btn b{font-weight:800}
html.temo-login-redesign #keypadToggle{
  padding:5px 12px;border:1px solid var(--tlr-line);border-radius:999px;
  background:var(--tlr-card-2);margin-bottom:7px;
}
html.temo-login-redesign #keypadToggle:hover{border-color:var(--tlr-gold);text-decoration:none}
html.temo-login-redesign #keypadToggle.active{background:var(--tlr-green);color:var(--tlr-cream);border-color:var(--tlr-green)}
html.temo-login-redesign .keypad{
  display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin-top:12px;
  animation:tlr-dropdown .3s ease both;
}
html.temo-login-redesign .keypad[hidden]{display:none}
html.temo-login-redesign .keypad-key{
  height:50px;border:1.5px solid var(--tlr-line);border-radius:14px;
  background:var(--tlr-card-2);color:var(--tlr-text);
  font-family:var(--tlr-head);font-size:1.1rem;font-weight:800;cursor:pointer;
  transition:border-color .15s,background .15s,transform .12s;
}
html.temo-login-redesign .keypad-key:hover{border-color:var(--tlr-gold);background:var(--tlr-gold-soft)}
html.temo-login-redesign[data-theme="dark"] .keypad-key:hover{background:rgba(215,161,60,.16)}
html.temo-login-redesign .keypad-key:active{transform:scale(.96);background:rgba(215,161,60,.3)}
html.temo-login-redesign .keypad-key-alt{font-size:.85rem;color:var(--tlr-muted)}

/* ── الأزرار الموحّدة ── */
html.temo-login-redesign .auth-btn{
  display:flex;align-items:center;justify-content:center;gap:10px;width:100%;
  height:57px;border:0;border-radius:16px;cursor:pointer;color:var(--tlr-cream);
  background:linear-gradient(135deg,var(--tlr-green-2),var(--tlr-green));
  font-family:var(--tlr-head);font-size:1.08rem;font-weight:800;
  box-shadow:0 12px 24px rgba(10,46,42,.28),inset 0 -3px 0 rgba(215,161,60,.85);
  transition:transform .18s,box-shadow .18s,opacity .18s,filter .18s;
}
html.temo-login-redesign .auth-btn:hover:not(:disabled){
  transform:translateY(-2px);filter:brightness(1.08);
  box-shadow:0 16px 30px rgba(10,46,42,.32),inset 0 -3px 0 var(--tlr-gold);
}
html.temo-login-redesign .auth-btn:active:not(:disabled){transform:translateY(0)}
html.temo-login-redesign .auth-btn:disabled{opacity:.62;cursor:wait}
html.temo-login-redesign .loading-spinner{
  display:inline-block;width:17px;height:17px;vertical-align:-3px;
  border:2.5px solid rgba(246,242,234,.35);border-top-color:var(--tlr-gold);
  border-radius:50%;animation:tlr-spin .7s linear infinite;
}
html.temo-login-redesign .auth-btn-ghost{
  display:flex;align-items:center;justify-content:center;gap:9px;width:100%;
  min-height:52px;padding:10px 16px;border-radius:16px;cursor:pointer;
  background:var(--tlr-card);border:1.5px solid var(--tlr-green);
  color:var(--tlr-green);font-family:var(--tlr-head);font-size:.95rem;font-weight:800;
  transition:background .18s,color .18s,transform .18s,box-shadow .18s,opacity .18s;
}
html.temo-login-redesign[data-theme="dark"] .auth-btn-ghost{
  background:transparent;border-color:var(--tlr-gold);color:var(--tlr-gold);
}
html.temo-login-redesign .auth-btn-ghost:hover:not(:disabled){
  background:var(--tlr-green);color:var(--tlr-cream);transform:translateY(-1px);
  box-shadow:0 10px 20px rgba(10,46,42,.2);
}
html.temo-login-redesign .auth-btn-ghost:disabled{opacity:.5;cursor:not-allowed}
html.temo-login-redesign button:focus-visible,
html.temo-login-redesign a:focus-visible,
html.temo-login-redesign input:focus-visible,
html.temo-login-redesign select:focus-visible{
  outline:3px solid rgba(215,161,60,.65);outline-offset:2px;
}

/* ── دخول صاحب المحل ── */
html.temo-login-redesign .owner-login-wrap{margin-top:20px}
html.temo-login-redesign .or-line{
  display:flex;align-items:center;gap:14px;margin-bottom:16px;
  color:var(--tlr-muted);font-size:.82rem;font-weight:700;
}
html.temo-login-redesign .or-line::before,
html.temo-login-redesign .or-line::after{
  content:"";flex:1;height:1px;
  background:linear-gradient(90deg,transparent,var(--tlr-line),transparent);
}
html.temo-login-redesign .owner-offline{
  margin-top:12px;padding:12px 15px;border-radius:14px;line-height:1.8;
  background:var(--tlr-gold-soft);border:1px solid var(--tlr-gold);color:#6d4c0d;
  font-size:.88rem;font-weight:600;animation:tlr-dropdown .3s ease both;
}
html.temo-login-redesign .owner-login-wrap.is-offline .auth-btn-ghost{opacity:.75}
html.temo-login-redesign .owner-box{
  margin-top:14px;padding:18px;border-radius:18px;background:var(--tlr-card-2);
  border:1px dashed var(--tlr-gold);animation:tlr-dropdown .34s ease both;
  transform-origin:top center;
}
html.temo-login-redesign .owner-hint{
  margin:0 0 14px;font-size:.88rem;line-height:1.9;color:var(--tlr-muted);
}
html.temo-login-redesign[data-theme] .owner-input{
  display:block;width:100%;height:52px;margin-bottom:11px;padding:0 15px;
  background:var(--tlr-field) !important;border:1.5px solid var(--tlr-line) !important;border-radius:14px;
  color:var(--tlr-text) !important;font-family:var(--tlr-body);font-size:.97rem;font-weight:600;
  transition:border-color .18s,box-shadow .18s;
}
html.temo-login-redesign .owner-input:hover{border-color:var(--tlr-gold)}
html.temo-login-redesign[data-theme] .owner-input:focus{
  outline:0;border-color:var(--tlr-green) !important;box-shadow:0 0 0 4px rgba(215,161,60,.25) !important;
}
html.temo-login-redesign[data-theme="dark"] .owner-input:focus{border-color:var(--tlr-gold)}
html.temo-login-redesign .owner-input::placeholder{color:var(--tlr-muted);font-weight:500}
html.temo-login-redesign select.owner-input{
  appearance:none;cursor:pointer;padding-inline-end:38px;
  background-image:
    linear-gradient(45deg,transparent 50%,var(--tlr-gold) 50%),
    linear-gradient(135deg,var(--tlr-gold) 50%,transparent 50%) !important;
  background-repeat:no-repeat !important;
  background-position:left 19px center,left 12px center !important;
  background-size:7px 7px !important;
}
html.temo-login-redesign .owner-code{letter-spacing:8px;text-align:center;font-family:var(--tlr-head);font-size:1.15rem}
html.temo-login-redesign .owner-pick-btn{
  display:block;width:100%;margin-bottom:9px;padding:13px;border-radius:14px;
  background:var(--tlr-card);border:1.5px solid var(--tlr-line);color:var(--tlr-text);
  font-family:var(--tlr-head);font-weight:800;cursor:pointer;
  transition:border-color .18s,transform .18s;
}
html.temo-login-redesign .owner-pick-btn:hover{border-color:var(--tlr-gold);transform:translateY(-1px)}
html.temo-login-redesign .owner-msg{
  margin-top:12px;font-size:.88rem;font-weight:700;line-height:1.8;color:var(--tlr-muted);
}
html.temo-login-redesign .owner-msg:empty{margin-top:0}
html.temo-login-redesign .tlr-msg-pop{animation:tlr-feedback-in .32s ease both}

/* ── مودال الاستعادة + قفل التحديث ── */
html.temo-login-redesign .auth-modal-overlay,
html.temo-login-redesign .update-overlay{
  display:none;position:fixed;inset:0;z-index:60;align-items:center;justify-content:center;
  padding:26px;background:rgba(7,26,23,.62);backdrop-filter:blur(6px);
}
html.temo-login-redesign .auth-modal-overlay.show,
html.temo-login-redesign .update-overlay.show{display:flex;animation:tlr-fade .28s ease both}
html.temo-login-redesign #forgotModal .auth-modal,
html.temo-login-redesign .update-overlay-card{
  width:min(560px,100%);max-height:calc(100vh - 52px);overflow-y:auto;
  background:var(--tlr-card);color:var(--tlr-text);
  border:1px solid var(--tlr-line);border-radius:24px;box-shadow:var(--tlr-shadow);
  animation:tlr-modal-in .36s cubic-bezier(.2,.9,.3,1.15) both;
}
html.temo-login-redesign #forgotModal .auth-modal-head{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:19px 22px;color:var(--tlr-cream);border-radius:24px 24px 0 0;
  background:linear-gradient(120deg,var(--tlr-green),var(--tlr-green-2));
  border-bottom:3px solid var(--tlr-gold);
}
html.temo-login-redesign #forgotModal .auth-modal-title{
  display:flex;align-items:center;gap:11px;
  font-family:var(--tlr-head);font-size:1.08rem;font-weight:800;
}
html.temo-login-redesign .auth-modal-icon{
  display:flex;align-items:center;justify-content:center;width:38px;height:38px;
  border-radius:12px;background:rgba(215,161,60,.18);
  border:1px solid rgba(215,161,60,.55);color:var(--tlr-gold);font-size:0;
}
html.temo-login-redesign .auth-modal-icon svg{width:19px;height:19px}
html.temo-login-redesign .auth-modal-close{
  flex:none;width:36px;height:36px;border-radius:11px;cursor:pointer;
  border:1px solid rgba(246,242,234,.3);background:rgba(246,242,234,.08);
  color:var(--tlr-cream);font-size:.95rem;transition:background .18s,transform .18s;
}
html.temo-login-redesign .auth-modal-close:hover{background:#b3402f;transform:rotate(90deg)}
html.temo-login-redesign #forgotModal .auth-modal-body{padding:22px}
html.temo-login-redesign .reset-lead{
  margin:0 0 16px;padding:13px 16px;border-radius:14px;line-height:1.9;
  background:var(--tlr-ok-bg);border:1px solid var(--tlr-ok-line);
  color:var(--tlr-text);font-size:.9rem;
}
html.temo-login-redesign .reset-step{margin-bottom:12px;animation:tlr-dropdown .32s ease both}
html.temo-login-redesign .owner-btn{
  display:flex;align-items:center;justify-content:center;width:100%;height:50px;
  border:0;border-radius:14px;cursor:pointer;color:var(--tlr-cream);
  background:linear-gradient(135deg,var(--tlr-green-2),var(--tlr-green));
  font-family:var(--tlr-head);font-size:.97rem;font-weight:800;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
  transition:transform .18s,filter .18s,opacity .18s;
}
html.temo-login-redesign .owner-btn:hover:not(:disabled){transform:translateY(-1px);filter:brightness(1.1)}
html.temo-login-redesign .owner-btn:disabled{opacity:.55;cursor:wait}
html.temo-login-redesign .reset-divider{
  display:flex;align-items:center;gap:14px;margin:20px 0 14px;
  color:var(--tlr-muted);font-size:.82rem;font-weight:700;
}
html.temo-login-redesign .reset-divider::before,
html.temo-login-redesign .reset-divider::after{
  content:"";flex:1;height:1px;background:var(--tlr-line);
}
html.temo-login-redesign .auth-modal-text{
  margin:0;font-size:.9rem;line-height:1.9;color:var(--tlr-muted);
}
html.temo-login-redesign .contact-info{margin-top:16px;display:grid;gap:10px}
html.temo-login-redesign .contact-item{
  display:flex;align-items:center;gap:13px;padding:13px 16px;border-radius:16px;
  background:var(--tlr-card-2);border:1.5px solid var(--tlr-line);
  transition:border-color .18s,transform .18s,box-shadow .18s;
}
html.temo-login-redesign .contact-item[onclick]{cursor:pointer}
html.temo-login-redesign .contact-item[onclick]:hover{
  border-color:var(--tlr-gold);transform:translateY(-1px);
  box-shadow:0 8px 18px rgba(10,46,42,.1);
}
html.temo-login-redesign .contact-icon{
  flex:none;display:flex;align-items:center;justify-content:center;
  width:42px;height:42px;border-radius:13px;background:var(--tlr-green);
  color:var(--tlr-gold);font-size:0;
}
html.temo-login-redesign .contact-icon svg{width:20px;height:20px}
html.temo-login-redesign .contact-label{font-size:.74rem;color:var(--tlr-muted);font-weight:700}
html.temo-login-redesign .contact-value{font-size:.94rem;font-weight:800;color:var(--tlr-text)}
html.temo-login-redesign #forgotModal .auth-modal-foot{
  display:flex;gap:11px;padding:0 22px 22px;
}
html.temo-login-redesign .auth-modal-btn{
  flex:1;height:52px;border-radius:15px;cursor:pointer;
  background:var(--tlr-card);border:1.5px solid var(--tlr-line);color:var(--tlr-text);
  font-family:var(--tlr-head);font-size:.95rem;font-weight:800;
  transition:border-color .18s,transform .18s,background .18s,color .18s;
}
html.temo-login-redesign .auth-modal-btn:hover{border-color:var(--tlr-gold);transform:translateY(-1px)}
html.temo-login-redesign .auth-modal-btn-primary{
  background:linear-gradient(135deg,var(--tlr-green-2),var(--tlr-green));
  border-color:var(--tlr-green);color:var(--tlr-cream);
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);
}
html.temo-login-redesign .update-overlay-card{max-width:430px;padding:34px 30px;text-align:center}
html.temo-login-redesign .update-overlay-icon{
  display:flex;align-items:center;justify-content:center;width:74px;height:74px;
  margin:0 auto;border-radius:24px;background:var(--tlr-gold-soft);
  border:1px solid var(--tlr-gold);color:#8a5f10;
}
html.temo-login-redesign .update-overlay-icon svg{width:36px;height:36px;animation:tlr-spin-slow 5s linear infinite}
html.temo-login-redesign .update-overlay-card h3{
  margin:17px 0 9px;font-family:var(--tlr-head);font-size:1.35rem;font-weight:800;
}
html.temo-login-redesign .update-overlay-card p{
  margin:0 0 20px;font-size:.92rem;line-height:1.9;color:var(--tlr-muted);
}
html.temo-login-redesign .update-overlay-btn{
  width:100%;height:54px;border:0;border-radius:15px;cursor:pointer;
  background:linear-gradient(135deg,var(--tlr-green-2),var(--tlr-green));
  color:var(--tlr-cream);font-family:var(--tlr-head);font-size:1rem;font-weight:800;
  box-shadow:inset 0 -3px 0 rgba(215,161,60,.85);transition:transform .18s,filter .18s;
}
html.temo-login-redesign .update-overlay-btn:hover{transform:translateY(-2px);filter:brightness(1.1)}

/* شريط تمرير هادئ داخل البطاقة/المودال */
html.temo-login-redesign .login-page::-webkit-scrollbar,
html.temo-login-redesign #forgotModal .auth-modal::-webkit-scrollbar{width:9px}
html.temo-login-redesign .login-page::-webkit-scrollbar-thumb,
html.temo-login-redesign #forgotModal .auth-modal::-webkit-scrollbar-thumb{
  background:rgba(215,161,60,.55);border-radius:99px;
}

/* ── حركات ── */
@keyframes tlr-rise{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
@keyframes tlr-card-in{from{opacity:0;transform:translateY(26px) scale(.985)}to{opacity:1;transform:none}}
@keyframes tlr-feedback-in{from{opacity:0;transform:translateY(-6px) scale(.99)}to{opacity:1;transform:none}}
@keyframes tlr-dropdown{from{opacity:0;transform:translateY(-8px) scaleY(.97)}to{opacity:1;transform:none}}
@keyframes tlr-fade{from{opacity:0}to{opacity:1}}
@keyframes tlr-modal-in{from{opacity:0;transform:translateY(22px) scale(.96)}to{opacity:1;transform:none}}
@keyframes tlr-spin{to{transform:rotate(360deg)}}
@keyframes tlr-spin-slow{to{transform:rotate(360deg)}}

/* ── شاشات أضيق/أقصر (حدّ النافذة الأدنى 1024×700) ── */
@media (max-width:760px){
  html.temo-login-redesign .brand-panel{display:flex;min-height:218px;padding-bottom:78px}
  html.temo-login-redesign .brand-line{display:block;max-width:420px}
  html.temo-login-redesign .auth-panel{width:calc(100vw - 28px);padding:26px 24px 24px}
  html.temo-login-redesign .user-cards{grid-template-columns:1fr}
}
@media (max-height:760px){
  html.temo-login-redesign .brand-panel{min-height:206px;padding-top:24px;padding-bottom:74px}
  html.temo-login-redesign .brand-mark{width:52px;height:52px;border-radius:16px;margin-bottom:7px}
  html.temo-login-redesign .brand-mark img{width:35px;height:35px}
  html.temo-login-redesign .brand-name{font-size:1.7rem}
  html.temo-login-redesign .brand-line{margin-top:6px;font-size:.8rem;line-height:1.7}
  html.temo-login-redesign .login-page{
    background:
      radial-gradient(720px 300px at 85% -60px,rgba(215,161,60,.20),transparent 60%),
      linear-gradient(180deg,var(--tlr-green) 0,var(--tlr-green-2) 206px,transparent 206px),
      var(--tlr-cream);
  }
  html.temo-login-redesign[data-theme="dark"] .login-page{
    background:
      radial-gradient(720px 300px at 85% -60px,rgba(215,161,60,.16),transparent 60%),
      linear-gradient(180deg,var(--tlr-green) 0,#0a2723 206px,transparent 206px),
      #071512;
  }
  html.temo-login-redesign .auth-panel{margin-top:-62px;padding-top:24px}
  html.temo-login-redesign .auth-head{margin-bottom:13px}
  html.temo-login-redesign .auth-title{font-size:1.55rem}
  html.temo-login-redesign .field-box{height:50px}
  html.temo-login-redesign .auth-btn{height:52px}
  html.temo-login-redesign .keypad-key{height:44px}
}
@media (prefers-reduced-motion:reduce){
  html.temo-login-redesign *,html.temo-login-redesign *::before,html.temo-login-redesign *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;
    transition-duration:.01ms !important;scroll-behavior:auto !important;
  }
}
`;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ELEMENT_IDS, CSS };
    return;
  }

  const ICONS = {
    store: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v10h16V10"/><path d="M3 6l1.7-3h14.6L21 6c0 1.7-1.3 3-3 3-1.2 0-2.2-.7-2.7-1.7C14.8 8.3 13.8 9 12.6 9h-1.2c-1.2 0-2.2-.7-2.7-1.7C8.2 8.3 7.2 9 6 9 4.3 9 3 7.7 3 6Z"/><path d="M9.5 20v-5h5v5"/></svg>',
    grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="4" y="4" width="4" height="4" rx="1"/><rect x="10" y="4" width="4" height="4" rx="1"/><rect x="16" y="4" width="4" height="4" rx="1"/><rect x="4" y="10" width="4" height="4" rx="1"/><rect x="10" y="10" width="4" height="4" rx="1"/><rect x="16" y="10" width="4" height="4" rx="1"/><rect x="4" y="16" width="4" height="4" rx="1"/><rect x="10" y="16" width="4" height="4" rx="1"/><rect x="16" y="16" width="4" height="4" rx="1"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5"/><path d="M16 5.2a3.5 3.5 0 0 1 0 5.9M17.8 15.4c2 .6 3.3 2.1 3.7 4.6"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 2.6v5.2c0 4.6-3 7.9-7 9.7-4-1.8-7-5.1-7-9.7V5.6Z"/><circle cx="12" cy="10.5" r="2"/><path d="M12 12.5V16"/></svg>',
    mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7 8.5 6 8.5-6"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 1-13.2 8L3 21l1.1-4.6A9 9 0 1 1 21 12Z"/><path d="M8.5 10.5c.5 2.5 2.5 4.5 5 5l1.5-1.5 2.5 1c-.3 1.4-1.4 2-2.8 1.8C10 16.2 7.8 14 7.2 9.6 7 8.2 7.6 7.1 9 6.8l1 2.5Z"/></svg>',
    building: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M16 9h3a1 1 0 0 1 1 1v11M2.5 21h19"/><path d="M8 7h2M8 11h2M8 15h2M12 7h.01M12 11h.01M12 15h.01"/></svg>',
    help: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.3A2.6 2.6 0 1 1 12 12.4V14"/><path d="M12 17.2h.01"/></svg>',
  };

  function iconSpan(name) {
    const span = document.createElement('span');
    span.className = 'tlr-btn-icon';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = ICONS[name];
    return span;
  }

  function apply() {
    const page = document.querySelector('.login-page');
    const authPanel = document.querySelector('.auth-panel');
    const brandPanel = document.querySelector('.brand-panel');
    if (!page || !authPanel || !brandPanel) return;
    if (document.documentElement.classList.contains('temo-login-redesign')) return;

    const style = document.createElement('style');
    style.className = 'tlr-style';
    style.textContent = CSS;
    document.head.appendChild(style);
    document.documentElement.classList.add('temo-login-redesign');

    /* إعادة ترتيب عرضية فقط: شريط الهوية فوق، البطاقة بعده متداخلة،
       وشريط الإصدار/الثيم/المساعدة في آخر الصفحة. العقد نفسها تُنقل،
       فتبقى معالجاتها ومراجع سكربتات البائع إليها كما هي. */
    page.insertBefore(brandPanel, authPanel);
    const brandBottom = brandPanel.querySelector('.brand-bottom');
    if (brandBottom) page.appendChild(brandBottom);
    const art = document.createElement('div');
    art.className = 'tlr-hero-art';
    art.setAttribute('aria-hidden', 'true');
    brandPanel.insertBefore(art, brandPanel.firstChild);

    /* منطقة تغذية راجعة واحدة تحت العنوان: تحديث/خطأ/نجاح/حدّ محاولات. */
    const inner = authPanel.querySelector('.auth-panel-inner');
    const head = inner && inner.querySelector('.auth-head');
    if (inner && head) {
      const feedback = document.createElement('div');
      feedback.className = 'tlr-feedback';
      head.insertAdjacentElement('afterend', feedback);
      ['updateChip', 'error', 'success', 'rateLimitWarning'].forEach((id) => {
        const node = document.getElementById(id);
        if (node) feedback.appendChild(node);
      });
    }

    /* أيقونات SVG جديدة مكان إيموجي العرض وحده — النصوص والمعالجات باقية.
       زر الثيم مستثنى: سكربت البائع يكتب أيقونته نصًا عند كل تبديل. */
    const modalIcon = document.querySelector('#forgotModal .auth-modal-icon');
    if (modalIcon) modalIcon.innerHTML = ICONS.shield;
    const contactIcons = document.querySelectorAll('#forgotModal .contact-icon');
    [ICONS.mail, ICONS.chat, ICONS.building].forEach((svg, i) => {
      if (contactIcons[i]) contactIcons[i].innerHTML = svg;
    });
    const pickerTitle = document.querySelector('.picker-title');
    if (pickerTitle) pickerTitle.insertBefore(iconSpan('users'), pickerTitle.firstChild);
    const keypadToggle = document.getElementById('keypadToggle');
    if (keypadToggle) keypadToggle.insertBefore(iconSpan('grid'), keypadToggle.firstChild);
    const helpLink = document.getElementById('helpLink');
    if (helpLink) helpLink.insertBefore(iconSpan('help'), helpLink.firstChild);
    const ownerToggle = document.querySelector('#ownerLoginWrap > button');
    if (ownerToggle) ownerToggle.insertBefore(iconSpan('store'), ownerToggle.firstChild);

    /* حركة رسائل قائمة فقط: حين يكتب كود البائع/الاستعادة نصًا في
       ownerMsg/resetMsg تُعاد حركة الظهور. لا حدث جديد ولا صوت. */
    if (typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver((mutations) => {
        mutations.forEach((m) => {
          const node = m.target.nodeType === 1 ? m.target : m.target.parentElement;
          if (!node || !node.textContent.trim()) return;
          node.classList.remove('tlr-msg-pop');
          void node.offsetWidth;
          node.classList.add('tlr-msg-pop');
        });
      });
      ['ownerMsg', 'resetMsg'].forEach((id) => {
        const node = document.getElementById(id);
        if (node) observer.observe(node, { childList: true, characterData: true, subtree: true });
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    apply();
  }
})();
