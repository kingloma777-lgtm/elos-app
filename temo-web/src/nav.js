'use strict';
// The panel sidebar, in one place.
//
// Why: the operator nav used to be copy-pasted into every /op template. Each
// copy drifted — only the content editor's copy listed the content editor, the
// password page and 2FA. So the panel's own front page (/op) offered no way to
// reach the site editor at all: you had to know the URL. Anything added to the
// panel from now on belongs in this list, and every page gets it.
//
// Merchant templates used to hardcode their own shorter nav for the same
// reason and drifted the same way (no renew/password/backups entries); they
// now pass `nav: navMerchant` and this list is the only definition.
//
// Each item also carries:
//   group — the sidebar section heading it sits under (items stay in order;
//           panel-head prints a heading whenever the group changes).
//   icon  — a name the existing partials/icon.ejs set understands
//           (register | box | chart | users | shield | phone).
//   hint  — one short Arabic line, shown as the link tooltip, so a new
//           operator/merchant can tell what a page is for before opening it.
const op = [
  { href: '/op', label: 'الرئيسية', group: 'نظرة عامة', icon: 'chart', hint: 'ملخص الحسابات والتراخيص والدفعات اللي محتاجة انتباهك' },

  { href: '/op/accounts', label: 'حسابات المحلات', group: 'العملاء', icon: 'users', hint: 'كل المحلات وفروعها وحالة تراخيصها' },
  { href: '/op/leads', label: 'طلبات التجربة', group: 'العملاء', icon: 'phone', hint: 'طلبات التجربة الجديدة من صفحة الموقع' },
  { href: '/op/password-resets', label: 'استرجاع كلمة السر', group: 'العملاء', icon: 'shield', hint: 'طلبات أكواد استرجاع كلمة سر البرنامج وحالة إرسالها بالبريد' },

  { href: '/op/payments', label: 'الدفعات', group: 'المال والتراخيص', icon: 'register', hint: 'مراجعة وتأكيد دفعات التجديد والاشتراك' },
  { href: '/op/licences/issue', label: 'إصدار مفتاح ترخيص', group: 'المال والتراخيص', icon: 'shield', hint: 'إصدار مفتاح لعميل جديد أو موجود ونسخه أو إرساله واتساب' },
  { href: '/op/licences', label: 'التراخيص', group: 'المال والتراخيص', icon: 'shield', hint: 'البحث في التراخيص وعرض المفتاح وحالته وانتهائه وجهازه' },

  { href: '/op/content', label: 'صفحة الموقع', group: 'الموقع والمنتج', icon: 'register', hint: 'تحرير محتوى الصفحة التسويقية والأسعار المعروضة' },
  { href: '/op/releases', label: 'نسخ البرنامج', group: 'الموقع والمنتج', icon: 'box', hint: 'إصدارات برنامج تيمو المنشورة للتحميل' },

  { href: '/op/audit', label: 'سجل الحركات', group: 'النظام والأمان', icon: 'register', hint: 'مين عمل إيه في اللوحة وامتى' },
  { href: '/op/operators', label: 'المشغّلون والأدوار', group: 'النظام والأمان', icon: 'users', hint: 'حسابات فريق التشغيل وصلاحيات كل واحد' },
  { href: '/op/diagnostics', label: 'تشخيص النظام', group: 'النظام والأمان', icon: 'chart', hint: 'حالة الخادم وقاعدة البيانات والنسخ الاحتياطية' },
  { href: '/op/password', label: 'كلمة السر', group: 'النظام والأمان', icon: 'shield', hint: 'تغيير كلمة سر حسابك في اللوحة' },
  { href: '/op/totp', label: 'التحقق بخطوتين', group: 'النظام والأمان', icon: 'phone', hint: 'ربط تطبيق المصادقة لحماية تسجيل الدخول' },
];

const merchant = [
  { href: '/m', label: 'الرئيسية', group: 'حسابي', icon: 'chart', hint: 'فروعك وحالة ترخيص كل فرع' },

  { href: '/m/renew', label: 'تجديد الاشتراك', group: 'الاشتراك', icon: 'shield', hint: 'تجديد ترخيص فرع أو شراء إضافة' },
  { href: '/m/history', label: 'دفعاتي', group: 'الاشتراك', icon: 'register', hint: 'سجل الدفعات وحالة تأكيد كل دفعة' },

  { href: '/m/backups', label: 'النسخ الاحتياطية', group: 'البرنامج', icon: 'box', hint: 'النسخ السحابية اللي وصلت من فروعك' },
  { href: '/m/downloads', label: 'تحميل البرنامج', group: 'البرنامج', icon: 'box', hint: 'تنزيل أحدث نسخة من برنامج تيمو' },

  { href: '/m/support', label: 'الدعم الفني', group: 'المساعدة والأمان', icon: 'phone', hint: 'كلّمنا لو في حاجة واقفة معاك' },
  { href: '/m/password', label: 'كلمة السر', group: 'المساعدة والأمان', icon: 'shield', hint: 'تغيير كلمة سر حسابك' },
];

module.exports = { op, merchant };
