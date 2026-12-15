// 📝 «البيان / السبب» بتاع القبض والصرف في كشف حساب العميل
//
// مودال «قبض» / «صرف» في كشف الحساب بيبعت السبب اللي المستخدم كتبه (notes) لراوت
// account-receipt / account-disbursement، والسيرفر بيخزّنه في
// safe_transactions.description. الكشف (client-statement) بيرجّعه كـ note.
// المشكلة: لما الخانة تتساب فاضية السيرفر بيكتب نص أوتوماتيك بدالها، وفيه مسارات
// تانية بتكتب نصوصها هي كمان — ودي لو ظهرت في الكشف هتبقى مجرد تكرار لاسم العميل
// على كشفه هو. فالدالة هنا بتفرّق بين «سبب كتبه المستخدم» و«نص أوتوماتيك».
//
// النصوص الأوتوماتيك المعروفة (كل اللي بيكتب client_payment / client_payout):
//   تحصيل (client_payment في الخزنة، أو cash_ledger بـ ref = client_payment_<id>):
//     • «تحصيل من العميل: <الاسم>»            ← راوت clients-payment لو مفيش notes
//     • «قبض من العميل: <الاسم>»               ← راوت account-receipt لو مفيش notes
//     • «تحصيل دين من العميل إلى <المحفظة>»    ← إيداع «تحصيل ديون» من صفحة الخزنة (safe.js)
//     • «تحصيل من نقطة البيع» / «دفعة من نقطة البيع» ← نقطة البيع (نسخ قديمة)
//     • «تحصيل من العميل في POS: <الاسم> (<المحفظة>)» ← درج الكاش (cash_ledger)
//       ولو الكاشير كتب سبب: «… (<المحفظة>) — <السبب>» → السبب بس هو اللي بيرجع
//     • «سداد من العميل <الاسم>»                ← بيانات seed-database التجريبية
//   دفع للعميل (client_payout):
//     • «دفع للعميل: <الاسم>»                  ← راوت clients-payout لو مفيش notes
//     • «صرف للعميل: <الاسم>»                  ← راوت account-disbursement لو مفيش notes
//
// الاسم في النص الأوتوماتيك هو اسم العميل **وقت التسجيل** (ممكن يكون اتغيّر بعدين)،
// عشان كده البادئة لوحدها كفاية ومش بنقارن بالاسم الحالي.
// دوال نقية (من غير DOM) عشان تتختبر بـjest — clients.html و clients.js بيستخدموها.
(function (root) {
  'use strict';

  const SEP = ' — ';
  const LABELS = { payment: 'تحصيل دفعة', payout: 'دفع للعميل' };

  // نصوص أوتوماتيك بالكامل (بعد تنضيف المسافات)
  const AUTO_PATTERNS = [
    /^(تحصيل|قبض) من العميل\s*:/,                 // تحصيل/قبض من العميل: الاسم
    /^تحصيل من العميل في POS\s*:/,                  // درج الكاش
    /^تحصيل دين من العميل إلى /,                    // صفحة الخزنة
    /^(تحصيل|دفعة) من نقطة البيع$/,                 // نقطة البيع
    /^سداد من العميل /,                             // بيانات تجريبية
    /^(دفع|صرف) للعميل\s*:/,                        // دفع/صرف للعميل: الاسم
  ];

  // نصوص هي نفسها اسم نوع الحركة — تكرارها بعد العنوان مالوش لازمة
  const GENERIC = new Set([
    'تحصيل دفعة', 'دفع للعميل', 'تحصيل', 'دفعة', 'تحصيل ديون', 'تحصيل دين',
    'قبض', 'صرف', 'قبض من عميل', 'صرف لعميل', 'قبض من العميل', 'صرف للعميل',
    'تحصيل من العميل', 'دفع لعميل',
  ]);

  // «تحصيل من العميل في POS: <الاسم> (<المحفظة>) — <السبب>» — راوت clients-payment
  // (from_pos) بيلزق سبب الكاشير بعد النص الأوتوماتيك. أول «) — » بعد اسم محفظة معروف
  // هو الفاصل، فالسبب نفسه ممكن يكون فيه «—» أو أقواس عادي.
  const POS_WITH_REASON = /^تحصيل من العميل في POS\s*:.*?\((?:كاش|محفظة إلكترونية|بنك|cash|mobile_wallet|bank)\) — (.+)$/;

  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  /**
   * السبب اللي المستخدم كتبه، أو '' لو النص أوتوماتيك/فاضي/مجرد اسم العميل.
   * @param {string} note       الـnote من client-statement (description أو cash_ledger.note)
   * @param {string} clientName اسم العميل الحالي (لو النص هو الاسم بس → '')
   */
  function clientStatementReason(note, clientName) {
    const text = clean(note);
    if (!text) return '';
    if (GENERIC.has(text)) return '';
    const name = clean(clientName);
    if (name && text === name) return '';
    const pos = POS_WITH_REASON.exec(text);
    if (pos) return clientStatementReason(pos[1], clientName);
    for (const re of AUTO_PATTERNS) if (re.test(text)) return '';
    return text;
  }

  /**
   * البيان في الكشف: «تحصيل دفعة» / «دفع للعميل»، ولو فيه سبب → «العنوان — السبب».
   * @param {'payment'|'payout'} kind
   */
  function clientStatementLabel(kind, note, clientName) {
    const label = LABELS[kind] || LABELS.payment;
    const reason = clientStatementReason(note, clientName);
    return reason ? label + SEP + reason : label;
  }

  const api = { clientStatementReason, clientStatementLabel, LABELS, SEP };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ElosClientStatementReason = api;
})(typeof window !== 'undefined' ? window : globalThis);

