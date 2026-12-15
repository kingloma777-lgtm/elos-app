// ═══════════════════════════════════════════════════════════════════
// 📅 pay-week.js — أسابيع الراتب الأسبوعي (مصدر واحد للسيرفر والواجهة)
// ═══════════════════════════════════════════════════════════════════
// الموظف اللي «دورة راتبه» أسبوعية (employees.pay_cycle = 'weekly') بيتحسب له
// راتب لكل أسبوع. الأسبوع بيبدأ من يوم ثابت للشركة كلها:
//   الإعداد `payrollWeekStart` (إعداد شركة في settings، branch_id = 0)
//   0 = الأحد … 6 = السبت — الافتراضي 6 (السبت → الجمعة).
//
// نفس الملف بيشتغل في مكانين (زي js/auto-price.js و js/country.js):
//   • الباك إند → require('./renderer/js/pay-week.js')
//   • الواجهة  → window.ElosPayWeek
//
// ⚠️ كل التواريخ هنا **أيام محلية بصيغة نص YYYY-MM-DD** — مفيش toISOString
//    ولا Date بتوقيت: الحساب بيتعمل على رقم اليوم (Date.UTC للأيام بس) فمفيش
//    إزاحة UTC ولا فرق توقيت صيفي يحرّك اليوم. البرنامج اتلسع قبل كده من
//    toISOString اللي بيرجّع يوم امبارح بعد نص الليل بتوقيت مصر.
// ═══════════════════════════════════════════════════════════════════
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ElosPayWeek = api;
})(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict';

  var KEY = 'payrollWeekStart';
  var DEFAULT_WEEK_START = 6; // السبت
  var DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  var MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var DAY_MS = 86400000;
  var YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  /** أول يوم في الأسبوع 0–6 — أي حاجة مش مفهومة = السبت */
  function normalizeWeekStart(v) {
    if (v === null || v === undefined || v === '') return DEFAULT_WEEK_START;
    var n = Number(v);
    return (isFinite(n) && n >= 0 && n <= 6 && Math.floor(n) === n) ? n : DEFAULT_WEEK_START;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /** يوم صالح؟ (2026-02-30 مش صالح) */
  function isYmd(s) {
    var m = YMD_RE.exec(String(s == null ? '' : s));
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1) return false;
    return d <= daysInMonth(y, mo);
  }

  /** رقم اليوم (أيام من 1970-01-01) — للحساب بس */
  function toDayNum(s) {
    var m = YMD_RE.exec(String(s));
    if (!m) throw new Error('تاريخ غير صحيح: ' + s);
    return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS);
  }
  function fromDayNum(n) {
    var d = new Date(n * DAY_MS);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }

  /**
   * أي مدخل → يوم محلي YYYY-MM-DD.
   * Date → بالتوقيت المحلي للجهاز (getFullYear/getMonth/getDate، مش UTC).
   * نص 'YYYY-MM-DD…' (حتى لو فيه ساعة زي created_at) → أول 10 حروف.
   */
  function toYmd(v) {
    if (v instanceof Date) {
      if (isNaN(v.getTime())) throw new Error('تاريخ غير صحيح');
      return v.getFullYear() + '-' + pad2(v.getMonth() + 1) + '-' + pad2(v.getDate());
    }
    var s = String(v == null ? '' : v).slice(0, 10);
    if (!isYmd(s)) throw new Error('تاريخ غير صحيح: ' + v);
    return s;
  }

  function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }
  function lastDayOfMonth(year, month) {
    return year + '-' + pad2(month) + '-' + pad2(daysInMonth(year, month));
  }
  function addDays(ymd, n) { return fromDayNum(toDayNum(toYmd(ymd)) + n); }
  /** 0 = الأحد … 6 = السبت */
  function weekday(ymd) { return new Date(toDayNum(toYmd(ymd)) * DAY_MS).getUTCDay(); }

  /** الأسبوع اللي فيه اليوم ده → { start, end } */
  function weekOf(date, weekStart) {
    var ws = normalizeWeekStart(weekStart);
    var d = toYmd(date);
    var back = (weekday(d) - ws + 7) % 7;
    var start = addDays(d, -back);
    return { start: start, end: addDays(start, 6) };
  }

  /** الأسبوع اللي بيبدأ من start (لازم يكون أول يوم أسبوع) مزاح n أسابيع */
  function shiftWeek(start, n, weekStart) {
    var w = weekOf(start, weekStart);
    var s = addDays(w.start, 7 * (Number(n) || 0));
    return { start: s, end: addDays(s, 6) };
  }

  /** start فعلاً أول يوم أسبوع حسب الإعداد؟ */
  function isWeekStart(start, weekStart) {
    if (!isYmd(start)) return false;
    return weekday(start) === normalizeWeekStart(weekStart);
  }

  /** آخر أسبوع خلص قبل النهارده (الافتراضي في شاشة الراتب) */
  function lastCompletedWeek(today, weekStart) {
    var cur = weekOf(today, weekStart);
    return shiftWeek(cur.start, -1, weekStart);
  }

  /** كل الأسابيع اللي فيها يوم واحد على الأقل من الشهر */
  function weeksOverlappingMonth(year, month, weekStart) {
    var first = year + '-' + pad2(month) + '-01';
    var last = lastDayOfMonth(year, month);
    var out = [];
    var w = weekOf(first, weekStart);
    while (w.start <= last) {
      out.push(w);
      w = { start: addDays(w.start, 7), end: addDays(w.end, 7) };
    }
    return out;
  }

  /** الأسبوع اللي فيه آخر يوم في الشهر — هو اللي بياخد مكافأة تارجت الشهر */
  function weekContainingMonthEnd(year, month, weekStart) {
    return weekOf(lastDayOfMonth(year, month), weekStart);
  }

  /**
   * الشهر اللي آخر يوم فيه واقع جوه الفترة (أسبوع = 7 أيام فيه نهاية شهر
   * واحدة بالكتير) → { year, month } أو null.
   */
  function monthEndInRange(start, end) {
    var s = toYmd(start), e = toYmd(end);
    var y = +e.slice(0, 4), m = +e.slice(5, 7);
    // نهاية شهر end نفسه، ولو مش جوه الفترة يبقى نهاية الشهر اللي قبله
    for (var i = 0; i < 2; i++) {
      var last = lastDayOfMonth(y, m);
      if (last >= s && last <= e) return { year: y, month: m };
      m -= 1; if (m < 1) { m = 12; y -= 1; }
    }
    return null;
  }

  /** شهر/سنة الصف = شهر آخر يوم في الأسبوع (عشان التقارير الشهرية) */
  function periodMonth(end) {
    var e = toYmd(end);
    return { year: +e.slice(0, 4), month: e.slice(5, 7) };
  }

  /** فترتين متداخلتين (شاملة الطرفين)؟ */
  function overlaps(aStart, aEnd, bStart, bEnd) {
    return toYmd(aStart) <= toYmd(bEnd) && toYmd(bStart) <= toYmd(aEnd);
  }

  /** الشهور (year/month) اللي الفترة بتلمسها — شهر أو اتنين للأسبوع */
  function monthsTouched(start, end) {
    var s = toYmd(start), e = toYmd(end);
    var y = +s.slice(0, 4), m = +s.slice(5, 7);
    var ey = +e.slice(0, 4), em = +e.slice(5, 7);
    var out = [];
    while (y < ey || (y === ey && m <= em)) {
      out.push({ year: y, month: m });
      m += 1; if (m > 12) { m = 1; y += 1; }
    }
    return out;
  }

  /**
   * اسم الأسبوع للعرض والوصف:
   *   نفس الشهر  → «8–14 نوفمبر 2026»
   *   شهرين      → «29 نوفمبر – 5 ديسمبر 2026»
   *   سنتين      → «29 ديسمبر 2026 – 4 يناير 2027»
   */
  function label(start, end) {
    var s = toYmd(start), e = toYmd(end);
    var sy = +s.slice(0, 4), sm = +s.slice(5, 7), sd = +s.slice(8, 10);
    var ey = +e.slice(0, 4), em = +e.slice(5, 7), ed = +e.slice(8, 10);
    if (sy === ey && sm === em) return sd + '–' + ed + ' ' + MONTH_NAMES[em - 1] + ' ' + ey;
    if (sy === ey) return sd + ' ' + MONTH_NAMES[sm - 1] + ' – ' + ed + ' ' + MONTH_NAMES[em - 1] + ' ' + ey;
    return sd + ' ' + MONTH_NAMES[sm - 1] + ' ' + sy + ' – ' + ed + ' ' + MONTH_NAMES[em - 1] + ' ' + ey;
  }

  /** «من السبت 8/11 إلى الجمعة 14/11» */
  function rangeLabel(start, end) {
    var s = toYmd(start), e = toYmd(end);
    var dm = function (x) { return (+x.slice(8, 10)) + '/' + (+x.slice(5, 7)); };
    return 'من ' + DAY_NAMES[weekday(s)] + ' ' + dm(s) + ' إلى ' + DAY_NAMES[weekday(e)] + ' ' + dm(e);
  }

  /** صف راتب أسبوعي؟ */
  function isWeekRow(row) {
    return !!row && row.period_type === 'week' && isYmd(row.period_start) && isYmd(row.period_end);
  }

  /** فترة صف الراتب للعرض: أسبوع → «أسبوع 8–14 نوفمبر 2026» · شهر → null (الصفحة تعرض الشهر زي ما هي) */
  function rowWeekLabel(row) {
    return isWeekRow(row) ? 'أسبوع ' + label(row.period_start, row.period_end) : null;
  }

  // ─────────────────────────────────────────────────────────────────
  // قواعد الراتب الأسبوعي (pure — السيرفر بيستخدمها وتستاهل تتست لوحدها)
  // ─────────────────────────────────────────────────────────────────

  /**
   * التحقق من أسبوع مطلوب لراتب.
   * @returns {{ok:true, start, end, month:'MM', year:number, targetMonth:{year,month}|null} | {ok:false, error}}
   */
  function resolveWeekPeriod(start, weekStart) {
    if (!isYmd(start)) return { ok: false, error: 'اختار الأسبوع — تاريخ بداية الأسبوع مش صحيح' };
    var ws = normalizeWeekStart(weekStart);
    if (!isWeekStart(start, ws)) {
      return { ok: false, error: 'بداية الأسبوع لازم تكون يوم ' + DAY_NAMES[ws] + ' (إعداد «أول يوم في أسبوع الرواتب»)' };
    }
    var end = addDays(start, 6);
    var pm = periodMonth(end);
    return { ok: true, start: start, end: end, month: pm.month, year: pm.year, targetMonth: monthEndInRange(start, end) };
  }

  /**
   * هل الأسبوع ده ياخد مكافأة تارجت الشهر؟
   *   • الأسبوع لازم يكون فيه آخر يوم في الشهر
   *   • ومكافأة الشهر ده ماتكونش اتحطت قبل كده على راتب لسه موجود
   *     (existingTarget = صف employee_targets للشهر · liveSalaryIds = رواتب مش ملغية)
   * @returns {{year, month} | null}
   */
  function targetMonthForWeek(start, end, existingTarget, isLiveSalary) {
    var tm = monthEndInRange(start, end);
    if (!tm) return null;
    if (existingTarget && existingTarget.applied_salary_id &&
        (typeof isLiveSalary !== 'function' || isLiveSalary(existingTarget.applied_salary_id))) {
      return null;
    }
    return tm;
  }

  var api = {
    KEY: KEY,
    DEFAULT_WEEK_START: DEFAULT_WEEK_START,
    DAY_NAMES: DAY_NAMES,
    MONTH_NAMES: MONTH_NAMES,
    normalizeWeekStart: normalizeWeekStart,
    isYmd: isYmd,
    toYmd: toYmd,
    addDays: addDays,
    weekday: weekday,
    daysInMonth: daysInMonth,
    lastDayOfMonth: lastDayOfMonth,
    weekOf: weekOf,
    shiftWeek: shiftWeek,
    isWeekStart: isWeekStart,
    lastCompletedWeek: lastCompletedWeek,
    weeksOverlappingMonth: weeksOverlappingMonth,
    weekContainingMonthEnd: weekContainingMonthEnd,
    monthEndInRange: monthEndInRange,
    monthsTouched: monthsTouched,
    periodMonth: periodMonth,
    overlaps: overlaps,
    label: label,
    rangeLabel: rangeLabel,
    isWeekRow: isWeekRow,
    rowWeekLabel: rowWeekLabel,
    resolveWeekPeriod: resolveWeekPeriod,
    targetMonthForWeek: targetMonthForWeek
  };

  // ── الواجهة: الإعداد من الداتابيز (الكاش المحلي الأول، زي auto-price.js) ──
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    var readLocal = function () {
      try { return JSON.parse(localStorage.getItem('appSettings') || '{}') || {}; } catch (e) { return {}; }
    };
    var _ws = normalizeWeekStart(readLocal()[KEY]);
    api.ready = (function () {
      try {
        if (typeof fetch !== 'function') return Promise.resolve(_ws);
        return fetch('elos-db://settings?key=' + KEY)
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) {
            if (d && (KEY in d)) _ws = normalizeWeekStart(d[KEY]);
            return _ws;
          })
          .catch(function () { return _ws; });
      } catch (e) { return Promise.resolve(_ws); }
    })();
    api.weekStart = function () { return _ws; };
    api.setWeekStart = function (v) { _ws = normalizeWeekStart(v); return _ws; };
  }

  return api;
});

