'use strict';

/**
 * محتوى الصفحة — مصدر حقيقة واحد، ومسوّدة منفصلة عن المنشور.
 *
 * قواعد تحكم هذا الملف:
 *
 *   (١) **لا HTML من المحرّر.** كل حقل نصّ عادي، والتنقية تحدث هنا على الخادم
 *       قبل التخزين، لا في المتصفح.
 *
 *   (٢) **الأسعار تُقرأ من هنا أيضًا.** اللوحة تبيع بالأسعار التي تعرضها
 *       الصفحة، فلو كانا مصدرين لتباعدا في أول تعديل.
 *
 *   (٣) **الحقائق لا تُحرَّر.** مدة التجربة هي عدد الأيام الذي يمنحه الخادم
 *       فعلًا، وعدد الشاشات والوحدات الجاهزة تُقاس من التطبيق. المحرّر يكتب
 *       النصّ، لكن `{days}` و`{screens}` و`{live}` تُستبدل عند العرض بالقيم
 *       الحقيقية، فلا يمكن لصفحة أن تعِد بثمانية أيام والخادم يمنح سبعة.
 */

const db = require('./db');
const config = require('./config');

const MAX_TEXT = 2000;
const MAX_ITEMS = 12;

/** يزيل أي وسم ويحوّل ما تبقّى نصًّا عاديًا. لا يمرّر شيئًا يشبه HTML. */
function cleanText(value, max = MAX_TEXT) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  s = s.replace(/<\s*(script|style|iframe|object|embed)[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ');
  s = s.replace(/<[^>]*>/g, ' ');
  s = s.replace(/[<>]/g, '');
  s = s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s.slice(0, max);
}

function cleanInt(value, { min = 0, max = 100000000 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function cleanList(value, build, max = MAX_ITEMS) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, max).map(build).filter(Boolean);
}

/** مسار الصورة: اسم ملف واحد داخل مجلد الرفع، لا رابط خارجي ولا `data:`. */
function cleanImagePath(value) {
  const s = String(value === null || value === undefined ? '' : value).trim();
  if (!s) return '';
  const m = /^\/assets\/uploads\/([A-Za-z0-9_-]{1,64}\.(?:webp|png|jpg))$/.exec(s);
  return m ? `/assets/uploads/${m[1]}` : '';
}

/**
 * الوحدات التسع الجاهزة. المتجر الإلكتروني ليس هنا: واجهته لم تُشحن بعد،
 * فلا يُعلَن عنه قبل ما يشتغل فعلًا. `status` مقصورة على قيمتين، و`evidence` أسماء مسارات مسجّلة
 * فعلًا في التطبيق تسند الوحدة — وهي ما يُطابَق في التقرير، لا شعار تسويقي.
 */
const MODULES = [
  {
    key: 'till',
    icon: 'till',
    title: 'كاشير',
    status: 'live',
    body: 'بيع سريع: امسح الباركود، اختار العميل، اقبض. الفاتورة تتطبع والنت مقطوع، وتقفيل الوردية في خطوة واحدة.',
    evidence: ['sell', 'invoice', 'held-invoices', 'product-search', 'return-sale', 'shift-closings'],
  },
  {
    key: 'stock',
    icon: 'stock',
    title: 'مخزون وأجهزة IMEI',
    status: 'live',
    body: 'الكمية اللي على الرف هي اللي في البرنامج. كل موبايل برقم IMEI بتاعه، وجرد وتالف وتنبيه للأصناف اللي قربت تخلص.',
    evidence: ['inventory', 'inventory-stats', 'warehouse-items', 'damaged-items', 'shortages', 'devices', 'device-history'],
  },
  {
    key: 'clients',
    icon: 'clients',
    title: 'عملاء وأقساط',
    status: 'live',
    body: 'كل عميل وله فواتيره ومديونيته وأقساطه ومواعيدها. تعرف مين عليه كام وإمتى، من غير ما تفتح دفتر.',
    evidence: ['clients', 'clients-add', 'general-accounts-summary', 'loyalty-summary'],
  },
  {
    key: 'repairs',
    icon: 'wrench',
    title: 'صيانة',
    status: 'live',
    body: 'كل جهاز داخل برقم أمر صيانة وحالته وقطع غياره، من الاستلام لحد ما يبقى جاهز لصاحبه.',
    evidence: ['repairs', 'repair-parts'],
  },
  {
    key: 'safe',
    icon: 'safe',
    title: 'خزينة ومصروفات',
    status: 'live',
    body: 'رصيد الخزينة وحركاتها والمصروفات مسجلة، وفرق الدرج بيبان وقت تقفيل الوردية مش آخر الشهر.',
    evidence: ['safe-balance', 'safe-transactions'],
  },
  {
    key: 'branches',
    icon: 'branches',
    title: 'فروع',
    status: 'live',
    body: 'كل فرع ببياناته وخزينته لوحده، والسعر لكل فرع على حدة — من غير نسبة من مبيعاتك.',
    evidence: ['branch-scopes', 'money-transfers'],
  },
  {
    key: 'employees',
    icon: 'team',
    title: 'موظفون وصلاحيات',
    status: 'live',
    body: 'كل موظف بدخوله وصلاحياته، وكل حركة مسجلة باسم اللي عملها.',
    evidence: ['users', 'current-user-role'],
  },
  {
    key: 'reports',
    icon: 'reports',
    title: 'تقارير',
    status: 'live',
    body: 'مكسبك النهاردة، أفضل صنف، وحركة الخزينة — من غير ما تجمع ورق آخر اليوم.',
    evidence: ['dashboard-kpis', 'dashboard-timeseries', 'sales-general-stats', 'profit-statement', 'vat-report'],
  },
  {
    key: 'backup',
    icon: 'backup',
    title: 'نسخ احتياطي ومزامنة',
    status: 'live',
    body: 'نسخة احتياطية مشفّرة من بياناتك ومزامنة بين الفروع، وشغلك اليومي على جهاز المحل حتى لو النت قطع.',
    // لا أسماء مسارات مختلقة: تُملأ من تقرير المطابقة لما تُراجَع الوحدة.
    evidence: [],
  },
];

/** الشكل الافتراضي. */
function defaults() {
  const plans = config.prices.plans;
  const addonKey = Object.keys(config.prices.addons)[0];
  const addon = addonKey ? config.prices.addons[addonKey] : null;

  return {
    topbar: {
      // لا وعد بصور «حقيقية» قبل أن توجد: الشريط يقول الشيء الوحيد المؤكد اليوم.
      text: 'السعر لكل فرع — من غير نسبة من مبيعاتك',
      href: '#plans',
    },
    // الهوية: ثلاث صور مختلفة الوظيفة، لا ثلاث نسخ من شيء واحد.
    //   wordmark — الشعار الطويل، للرأس حيث توجد مساحة أفقية وأرضية فاتحة.
    //   icon     — المربّع، للأيقونة والتذييل (أرضية داكنة) وبيانات المنظّمة.
    //   share    — بطاقة المشاركة، لما يظهر في واتساب وفيسبوك.
    // كلها فاضية افتراضيًا: الصفحة تعرض العلامة النصّية حتى يرفع صاحبها صوره.
    brand: {
      wordmark: '',
      wordmark_alt: 'تيمو',
      icon: '',
      icon_alt: 'تيمو',
      share: '',
      share_alt: 'تيمو — كاشير ومخزون لمحلات الموبيلات',
    },
    hero: {
      eyebrow: 'نسخة سطح المكتب · تعمل بدون إنترنت',
      headline: 'نظام كاشير ومخزون لمحلات الموبيلات في مصر',
      lede:
        'بيشتغل على جهاز المحل. بيبيع ويطبع والنت مقطوع، ونسختك الاحتياطية مشفّرة — بياناتك مش مكشوفة لحد.',
      proof: '{live} وحدات جاهزة النهاردة: كاشير ومخزون وصيانة وخزينة وفروع وتقارير — والسعر لكل فرع، من غير نسبة من مبيعاتك.',
      cta_primary: 'ابدأ تجربة {days} أيام',
      cta_secondary: 'شوف الأسعار',
      note: 'من غير بطاقة بنكية. التجربة بتتفعّل بمفتاح بيوصلك على واتساب.',
      // صورة حقيقية من البرنامج لو رُفعت من لوحة التحكم، وهي الأولوية
      // دائمًا. فاضية معناها: رسم توضيحي مولّد للواجهة (mock-pos.svg)
      // مكتوب عليه إنه رسم توضيحي، لا لقطة شاشة مُدّعاة.
      image: '',
      image_alt: '',
    },
    pain: {
      title: 'لو شغّال بدفتر وقلم، هتعرف الكلام ده',
      intro:
        'مش مشكلة إن الشغل كتير. المشكلة إن كل حاجة متسجلة في مكان، وكل مكان بيقول رقم مختلف.',
      items: [
        { title: 'الدرج مش مظبوط', body: 'آخر اليوم الدرج فيه أقل من المتوقع، ومحدش عارف الفرق جاي منين.' },
        {
          title: 'المخزون مش زي الرف',
          body: 'الكمية في الدفتر غير اللي على الرف، فبتطلب بضاعة مش محتاجها أو تقع في صنف خلص.',
        },
        { title: 'الصيانة بتتوه', body: 'جهاز دخل من أسبوع، ومحدش فاكر هو فين ولا صاحبه مين.' },
        {
          title: 'مفيش تقرير تعرف منه مكسبك',
          body: 'بتبيع كتير وبتحس إن مفيش فلوس. مفيش رقم يقولك كسبت كام فعلًا.',
        },
      ],
    },
    sections: {
      modules_title: 'اللي بتحتاجه فعلًا في يوم شغل',
      modules_intro: 'تسع وحدات جاهزة وبتشتغل النهاردة في محلك — واللي لسه ما اشتغلش مش هنعلن عنه.',
      screens_title: 'شاشات البرنامج',
      screens_intro:
        'كاشير، مخزون، صيانة، خزينة، وتقارير. الرسوم دي توضيحية لشكل الشاشات، وتتستبدل بلقطات حقيقية من لوحة التحكم.',
      why_title: 'ليه تيمو مش زي أي نظام تاني',
      why_intro: 'خمس حاجات بتفرق معاك بعد أول شهر.',
      plans_title: 'الأسعار واضحة، لكل فرع',
      plans_intro:
        'السعر لكل فرع على حدة، وبتدفع مرة واحدة في السنة أو مرة واحدة للأبد. مفيش رسوم مخفية ومفيش نسبة من مبيعاتك.',
      steps_title: 'أربع خطوات وتبدأ تبيع',
      steps_intro: 'من غير ما حد يجي عندك، ومن غير ما تسيب المحل.',
      faq_title: 'أسئلة بتتكرر',
    },
    why: [
      { title: 'بياناتك على جهازك', body: 'قاعدة البيانات على جهاز المحل. لو النت قطع، الشغل ما بيقفش.' },
      {
        title: 'نسخة مشفّرة، مش بيانات مكشوفة',
        body: 'شغلك اليومي على جهاز المحل. النسخة الاحتياطية والمزامنة مشفّرة قبل ما تطلع، فبياناتك مش مكشوفة لحد.',
      },
      { title: 'بيبيع والنت قاطع', body: 'الفاتورة تتطبع والباركود يتقرأ من غير إنترنت خالص.' },
      { title: 'مفيش نسبة من مبيعاتك', body: 'بتدفع سعر الخطة وبس. مش بناخد نسبة ولا عمولة على البيعة.' },
      {
        title: 'ترخيص مدى الحياة متاح',
        body: 'دفعة واحدة، والترخيص مش بينتهي. التحديثات سنة كاملة بعد الشراء.',
      },
    ],
    steps: [
      { n: '١', title: 'ابعت طلبك', body: 'سيب اسم محلك ورقم واتساب. الطلب بيتسجل عندنا فورًا.' },
      {
        n: '٢',
        title: 'نرد عليك',
        body: 'بنتكلم على واتساب، نتفق على الخطة والفرع، ونجاوب أي سؤال قبل ما تدفع.',
      },
      {
        n: '٣',
        title: 'نفعّل التجربة',
        body: 'مفتاح تجربة {days} أيام على فرع واحد، من غير بطاقة بنكية.',
      },
      {
        n: '٤',
        title: 'تبدأ تبيع',
        body: 'تسجّل أصنافك، تطبع أول فاتورة، وتشوف تقرير اليوم في نفس اللحظة.',
      },
    ],
    // الوحدات موجودة هنا أيضًا، لا في `normalise` وحدها: `defaults()` هي ما
    // يُعاد حين تكون الجدول فاضيًا أو غير موجود، ولو غابت الوحدات لسقطت الصفحة
    // في أول نشر على قاعدة بيانات جديدة.
    modules: MODULES.map((m) => ({
      key: m.key,
      icon: m.icon,
      status: m.status,
      evidence: m.evidence,
      title: m.title,
      body: m.body,
    })),
    screens: [
      { key: 'till', title: 'الكاشير', alt: 'رسم توضيحي لشاشة الكاشير في تيمو: أصناف وفاتورة وإجمالي وزر قبض وطباعة', image: '' },
      { key: 'stock', title: 'المخزون وأجهزة IMEI', alt: 'رسم توضيحي لشاشة المخزون في تيمو: أجهزة بأرقام IMEI وكميات وتنبيه قرب النفاد', image: '' },
      { key: 'repairs', title: 'الصيانة', alt: 'رسم توضيحي لشاشة الصيانة في تيمو: أوامر صيانة بحالات الاستلام والتنفيذ والجاهزية', image: '' },
      { key: 'safe', title: 'الخزينة والوردية', alt: 'رسم توضيحي لشاشة الخزينة في تيمو: رصيد الخزينة وحركاتها وتقفيل الوردية', image: '' },
      { key: 'report', title: 'التقارير', alt: 'رسم توضيحي لشاشة التقارير في تيمو: مبيعات اليوم وصافي الربح ورسم آخر سبعة أيام', image: '' },
    ],
    faq: [
      {
        q: 'البرنامج بيشتغل من غير إنترنت؟',
        a: 'أيوه. الكاشير والمخزون والتقارير كلها على جهاز المحل، والبيع شغّال والنت مقطوع.',
      },
      {
        q: 'بياناتي بتروح للسيرفر؟',
        a: 'شغلك اليومي على جهاز المحل. اللي بيطلع هو نسخة احتياطية مشفّرة ومزامنة بين الفروع، مش بيانات مكشوفة.',
      },
      { q: 'التجربة كام يوم؟', a: 'تجربة {days} أيام على فرع واحد، من غير بطاقة بنكية. بعدها تقرر.' },
      { q: 'بتاخدوا نسبة من المبيعات؟', a: 'لأ. بتدفع سعر الخطة وبس، مفيش نسبة ولا عمولة.' },
      {
        q: 'ينفع أكتر من فرع؟',
        a: 'أيوه. السعر لكل فرع على حدة، وكل فرع ببياناته وخزينته، مع نسخ احتياطي مشفّر ومزامنة بين الفروع.',
      },
    ],
    cta: {
      form_title: 'سيب اسم محلك ورقمك',
      form_body:
        'بنبعتلك مفتاح التجربة على واتساب، وبنرد على أي سؤال قبل ما تدفع حاجة. الطلب بيتسجل عندنا فورًا.',
      form_note: 'التجربة {days} أيام على فرع واحد، وبعدها تقرر. مفيش تجديد تلقائي ومفيش خصم من كارت.',
      submit: 'ابعت الطلب',
    },
    prices: {
      trial: {
        label_ar: plans.trial.label_ar,
        amount_egp: plans.trial.amount_egp,
        per: plans.trial.per,
        features: plans.trial.features_ar.slice(),
      },
      annual: {
        label_ar: plans.annual.label_ar,
        amount_egp: plans.annual.amount_egp,
        per: plans.annual.per,
        features: plans.annual.features_ar.slice(),
      },
      lifetime: {
        label_ar: plans.lifetime.label_ar,
        amount_egp: plans.lifetime.amount_egp,
        per: plans.lifetime.per,
        features: plans.lifetime.features_ar.slice(),
      },
      addon: addon
        ? { label_ar: addon.label_ar, amount_egp: addon.amount_egp, summary_ar: addon.summary_ar }
        : null,
    },
  };
}

/**
 * يُطبّع أي مدخل إلى الشكل الكامل. الحقول الغائبة تُقرأ من `base` — وهو
 * المسوّدة الحالية عند الحفظ — فلا يمحو حفظٌ جزئي ما لم يُرسَل.
 */
function normalise(input, base) {
  const d = base && typeof base === 'object' ? base : defaults();
  const src = input && typeof input === 'object' ? input : {};

  const text = (obj, key, fallback) =>
    cleanText(obj && obj[key] !== undefined ? obj[key] : fallback, MAX_TEXT);

  const hero = src.hero || {};
  const brand = src.brand || {};
  const topbar = src.topbar || {};
  const pain = src.pain || {};
  const sections = src.sections || {};
  const cta = src.cta || {};
  const prices = src.prices || {};

  const priceBlock = (key) => {
    const p = prices[key] || {};
    const fb = d.prices[key];
    return {
      label_ar: cleanText(p.label_ar !== undefined ? p.label_ar : fb.label_ar, 60),
      // Charged price only (config/prices.json): an authored amount here was
      // silently overridden on the page, so editing it changed nothing.
      amount_egp: config.prices.plans[key] ? Number(config.prices.plans[key].amount_egp) : cleanInt(fb.amount_egp),
      per: cleanText(p.per !== undefined ? p.per : fb.per, 80),
      features: cleanList(p.features !== undefined ? p.features : fb.features, (f) => cleanText(f, 120)),
    };
  };

  return {
    topbar: {
      text: text(topbar, 'text', d.topbar.text),
      // Fragment or same-site path only — never javascript:/external URLs
      // authored through the editor (stored-XSS / open-redirect surface).
      href: (() => {
        const h = cleanText(topbar.href !== undefined ? topbar.href : d.topbar.href, 80);
        return /^(#[A-Za-z0-9_-]+|\/(?!\/)[A-Za-z0-9_\/-]*)$/.test(h) ? h : '#plans';
      })(),
    },
    // الصور تمرّ من `cleanImagePath` مثل كل صورة أخرى: مسار داخلي فقط.
    brand: {
      wordmark: cleanImagePath(brand.wordmark !== undefined ? brand.wordmark : d.brand.wordmark),
      wordmark_alt: text(brand, 'wordmark_alt', d.brand.wordmark_alt),
      icon: cleanImagePath(brand.icon !== undefined ? brand.icon : d.brand.icon),
      icon_alt: text(brand, 'icon_alt', d.brand.icon_alt),
      share: cleanImagePath(brand.share !== undefined ? brand.share : d.brand.share),
      share_alt: text(brand, 'share_alt', d.brand.share_alt),
    },
    hero: {
      eyebrow: text(hero, 'eyebrow', d.hero.eyebrow),
      headline: text(hero, 'headline', d.hero.headline),
      lede: text(hero, 'lede', d.hero.lede),
      proof: text(hero, 'proof', d.hero.proof),
      cta_primary: text(hero, 'cta_primary', d.hero.cta_primary),
      cta_secondary: text(hero, 'cta_secondary', d.hero.cta_secondary),
      note: text(hero, 'note', d.hero.note),
      image: cleanImagePath(hero.image !== undefined ? hero.image : d.hero.image),
      image_alt: text(hero, 'image_alt', d.hero.image_alt),
    },
    pain: {
      title: text(pain, 'title', d.pain.title),
      intro: text(pain, 'intro', d.pain.intro),
      items: cleanList(pain.items !== undefined ? pain.items : d.pain.items, (i) => {
        const title = cleanText(i && i.title, 80);
        if (!title) return null;
        return { title, body: cleanText(i && i.body, 400) };
      }),
    },
    sections: {
      modules_title: text(sections, 'modules_title', d.sections.modules_title),
      modules_intro: text(sections, 'modules_intro', d.sections.modules_intro),
      screens_title: text(sections, 'screens_title', d.sections.screens_title),
      screens_intro: text(sections, 'screens_intro', d.sections.screens_intro),
      why_title: text(sections, 'why_title', d.sections.why_title),
      why_intro: text(sections, 'why_intro', d.sections.why_intro),
      plans_title: text(sections, 'plans_title', d.sections.plans_title),
      plans_intro: text(sections, 'plans_intro', d.sections.plans_intro),
      steps_title: text(sections, 'steps_title', d.sections.steps_title),
      steps_intro: text(sections, 'steps_intro', d.sections.steps_intro),
      faq_title: text(sections, 'faq_title', d.sections.faq_title),
    },
    why: cleanList(src.why !== undefined ? src.why : d.why, (w) => {
      const title = cleanText(w && w.title, 80);
      if (!title) return null;
      return { title, body: cleanText(w && w.body, 400) };
    }),
    steps: cleanList(src.steps !== undefined ? src.steps : d.steps, (s) => {
      const title = cleanText(s && s.title, 80);
      if (!title) return null;
      return { n: cleanText(s && s.n, 4), title, body: cleanText(s && s.body, 400) };
    }),
    // الوحدات: النصّ يُحرَّر، والحالة والمسارات تُقرأ من `MODULES` وحدها —
    // فلا يمكن لمحرّر أن يعلن وحدة جاهزة وهي ليست كذلك.
    modules: MODULES.map((m) => {
      const authored = (Array.isArray(src.modules) ? src.modules : (d.modules || [])).find(
        (x) => x && x.key === m.key
      );
      return {
        key: m.key,
        icon: m.icon,
        status: m.status,
        evidence: m.evidence,
        title: cleanText(authored && authored.title !== undefined ? authored.title : m.title, 80),
        body: cleanText(authored && authored.body !== undefined ? authored.body : m.body, 400),
      };
    }),
    screens: cleanList(src.screens !== undefined ? src.screens : d.screens, (s) => {
      const key = cleanText(s && s.key, 24);
      if (!key) return null;
      return {
        key,
        title: cleanText(s && s.title, 80),
        alt: cleanText(s && s.alt, 240),
        image: cleanImagePath(s && s.image),
      };
    }, 8),
    faq: cleanList(src.faq !== undefined ? src.faq : d.faq, (f) => {
      const q = cleanText(f && f.q, 200);
      if (!q) return null;
      return { q, a: cleanText(f && f.a, 800) };
    }),
    cta: {
      form_title: text(cta, 'form_title', d.cta.form_title),
      form_body: text(cta, 'form_body', d.cta.form_body),
      form_note: text(cta, 'form_note', d.cta.form_note),
      submit: text(cta, 'submit', d.cta.submit),
    },
    prices: {
      trial: priceBlock('trial'),
      annual: priceBlock('annual'),
      lifetime: priceBlock('lifetime'),
      addon: d.prices.addon
        ? {
            label_ar: cleanText(
              (prices.addon && prices.addon.label_ar) !== undefined
                ? prices.addon.label_ar
                : d.prices.addon.label_ar,
              60
            ),
            amount_egp: (() => {
              const charged = Object.values(config.prices.addons || {})[0];
              return charged ? Number(charged.amount_egp) : cleanInt(d.prices.addon.amount_egp);
            })(),
            summary_ar: cleanText(
              (prices.addon && prices.addon.summary_ar) !== undefined
                ? prices.addon.summary_ar
                : d.prices.addon.summary_ar,
              200
            ),
          }
        : null,
    },
  };
}

/**
 * يستبدل `{days}` و`{screens}` و`{live}` بالقيم الحقيقية. هذا هو المكان الوحيد
 * الذي تصير فيه الأرقام أرقامًا، فلا يمكن لصفحة أن تعِد بمدة لا يمنحها الخادم.
 */
function applyFacts(content, facts) {
  const digits = facts.arabicDigits;
  const map = {
    '{days}': digits(facts.days),
    '{screens}': digits(facts.screens),
    '{live}': digits(facts.live),
  };
  const swap = (value) =>
    typeof value === 'string'
      ? Object.entries(map).reduce((acc, [token, replacement]) => acc.split(token).join(replacement), value)
      : value;

  // Deep swap: {days}/{screens}/{live} must resolve in EVERY authored field
  // (why, modules, plan features, faq questions...), not a hand-listed subset
  // that silently leaves literal tokens on the page.
  const deep = (v) =>
    typeof v === 'string' ? swap(v)
    : Array.isArray(v) ? v.map(deep)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).map(([k, val]) => [k, deep(val)]))
      : v;
  return deep(JSON.parse(JSON.stringify(content)));
}

const asJson = (value) => (typeof value === 'string' ? JSON.parse(value) : value);

async function row() {
  const r = await db.one(
    'SELECT id, draft, published, version, draft_at, published_at FROM site_content WHERE id = 1'
  );
  if (r) {
    return {
      draft: asJson(r.draft),
      published: asJson(r.published),
      version: Number(r.version),
      draftAt: r.draft_at,
      publishedAt: r.published_at,
    };
  }
  const d = defaults();
  return { draft: d, published: d, version: 1, draftAt: null, publishedAt: null };
}

async function getPublished() {
  try {
    const r = await row();
    return normalise(r.published);
  } catch (err) {
    // الصفحة لازم تفتح حتى لو القراءة فشلت، لكن الفشل لا يُخفى: كان `catch`
    // صامتًا فأعاد `defaults()` ناقصة الوحدات وأسقط الصفحة بخطأ غامض لاحقًا.
    console.warn('[content] reading the published page failed:', err.message);
    return normalise(defaults());
  }
}

async function getDraft() {
  const r = await row();
  return {
    content: normalise(r.draft),
    version: r.version,
    draftAt: r.draftAt,
    publishedAt: r.publishedAt,
  };
}

async function saveDraft(input, actor) {
  const r = await row();
  const next = normalise(input, normalise(r.draft));
  await db.q(
    `INSERT INTO site_content (id, draft, published, version, draft_at, published_at)
     VALUES (1, ?, ?, ?, NOW(), NULL)
     ON DUPLICATE KEY UPDATE draft = VALUES(draft), draft_at = NOW()`,
    [JSON.stringify(next), JSON.stringify(r.published), r.version]
  );
  return { content: next, version: r.version, actor };
}

async function publish(actor) {
  const r = await row();
  const next = normalise(r.draft);
  const version = Number(r.version) + 1;

  await db.q(
    `INSERT INTO site_content (id, draft, published, version, draft_at, published_at)
     VALUES (1, ?, ?, ?, NOW(), NOW())
     ON DUPLICATE KEY UPDATE published = VALUES(published), version = VALUES(version), published_at = NOW()`,
    [JSON.stringify(next), JSON.stringify(next), version]
  );
  await db.q(
    'INSERT INTO site_content_versions (version, data, action, actor, created_at) VALUES (?,?,?,?,NOW())',
    [version, JSON.stringify(next), 'publish', actor || null]
  );

  return { version, content: next };
}

async function versions(limit = 20) {
  return db.q(
    'SELECT id, version, action, actor, created_at FROM site_content_versions ORDER BY id DESC LIMIT ?',
    [Number(limit)]
  );
}

/** استرجاع نسخة إلى المسوّدة — لا يُنشر تلقائيًا. */
async function restore(versionId, actor) {
  const v = await db.one('SELECT id, version, data FROM site_content_versions WHERE id = ?', [versionId]);
  if (!v) throw new Error('النسخة غير موجودة');
  const content = normalise(asJson(v.data));

  await db.q(
    `INSERT INTO site_content (id, draft, published, version, draft_at, published_at)
     VALUES (1, ?, ?, ?, NOW(), NULL)
     ON DUPLICATE KEY UPDATE draft = VALUES(draft), draft_at = NOW()`,
    [JSON.stringify(content), JSON.stringify(content), v.version]
  );
  await db.q(
    'INSERT INTO site_content_versions (version, data, action, actor, created_at) VALUES (?,?,?,?,NOW())',
    [v.version, JSON.stringify(content), 'restore', actor || null]
  );
  return { content, version: v.version };
}

module.exports = {
  MODULES,
  defaults,
  normalise,
  cleanText,
  cleanImagePath,
  applyFacts,
  getPublished,
  getDraft,
  saveDraft,
  publish,
  versions,
  restore,
};
