/**
 * ELOS Accounting System - Lucide Icons Initializer
 * Version: 2.0
 * Description: Initializes and manages Lucide icons throughout the application
 */

(function() {
  'use strict';

  /**
   * Initialize Lucide icons
   */
  function initLucideIcons() {
    if (typeof lucide === 'undefined') {
      console.warn('[Lucide] Lucide library not loaded');
      return false;
    }

    try {
      lucide.createIcons();
      console.log('[Lucide] Icons initialized successfully');
      return true;
    } catch (error) {
      console.error('[Lucide] Failed to initialize icons:', error);
      return false;
    }
  }

  /**
   * Refresh icons (useful after dynamic content updates)
   */
  function refreshIcons(container) {
    if (typeof lucide === 'undefined') {
      console.warn('[Lucide] Lucide library not loaded');
      return;
    }

    try {
      if (container) {
        // ⚠️ الحلقة كانت بتنادي createIcons **مرة لكل أيقونة**. كل نداء
        //    بيعيد تجهيز مكتبة الأيقونات من الأول، فالتكلفة خطية بعدد
        //    الأيقونات مش بحجم الشغل. **مقيس** على جدول الموردين (268
        //    أيقونة): الحلقة 2083ms، النداء المجمّع 7ms — نفس النتيجة
        //    بالظبط (268 SVG). ده كان بيأخّر فتح العملاء والموردين
        //    ثانيتين بعد ما البيانات وصلت أصلًا في 12ms.
        const icons = container.querySelectorAll('[data-lucide]');
        if (icons.length) lucide.createIcons({ nodes: Array.from(icons) });
      } else {
        // Refresh all icons
        lucide.createIcons();
      }
    } catch (error) {
      console.error('[Lucide] Failed to refresh icons:', error);
    }
  }

  /**
   * Create a single icon element
   * @param {string} name - Icon name (e.g., 'shopping-cart', 'users')
   * @param {Object} options - Icon options
   * @returns {HTMLElement} Icon element
   */
  function createIcon(name, options = {}) {
    const {
      size = 24,
      color = 'currentColor',
      strokeWidth = 2,
      className = ''
    } = options;

    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', name);
    icon.style.width = `${size}px`;
    icon.style.height = `${size}px`;
    icon.style.color = color;
    icon.style.strokeWidth = `${strokeWidth}px`;

    if (className) {
      icon.className = className;
    }

    // Immediately render if Lucide is available
    if (typeof lucide !== 'undefined') {
      lucide.createIcons({ nodes: [icon] });
    }

    return icon;
  }

  /**
   * Replace emoji with Lucide icon
   * @param {HTMLElement} element - Element containing emoji
   * @param {string} iconName - Lucide icon name
   */
  function replaceEmoji(element, iconName) {
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', iconName);
    element.replaceWith(icon);

    if (typeof lucide !== 'undefined') {
      lucide.createIcons({ nodes: [icon] });
    }
  }

  /**
   * Emoji to Lucide icon mapping
   */
  const emojiToIconMap = {
    // Navigation & Pages
    '🛒': 'shopping-cart',
    '📦': 'package',
    '🎧': 'headphones',
    '💰': 'wallet',
    '👥': 'users',
    '🏭': 'building-2',
    '👔': 'user-cog',
    '📈': 'trending-up',
    '🛍️': 'shopping-bag',
    '📊': 'bar-chart-3',
    '⚙️': 'settings',

    // Actions
    '➕': 'plus',
    '🗑️': 'trash-2',
    '✏️': 'pencil',
    '🔍': 'search',
    '💾': 'save',
    '🖨️': 'printer',
    '📤': 'download',
    '❌': 'x',
    '✅': 'check',
    '⚠️': 'alert-triangle',
    'ℹ️': 'info',

    // Time & Date
    '🕐': 'clock',
    '📅': 'calendar',

    // Device & Tech
    '📱': 'smartphone',
    '📟': 'scan-barcode',

    // Arrows & Directions
    '⬇️': 'arrow-down-circle',
    '⬆️': 'arrow-up-circle',
    '←': 'arrow-right', // RTL
    '→': 'arrow-left',  // RTL

    // Theme
    '🌙': 'moon',
    '☀️': 'sun',

    // Status
    '✔️': 'check-circle',
    '❎': 'x-circle',

    // Money
    '💵': 'banknote',
    '💳': 'credit-card',

    // Communication
    '📞': 'phone',
    '✉️': 'mail',

    // Files
    '📁': 'folder',
    '📄': 'file-text',
    '📜': 'file-text',
    '💸': 'banknote',

    // Other
    '🏠': 'home',
    '🔒': 'lock',
    '🔓': 'unlock',
    '🔔': 'bell',
    '⭐': 'star',
    '❤️': 'heart',
    '🔄': 'refresh-cw',
    '📋': 'clipboard',
    '🏷️': 'tag',
  };

  /**
   * Get icon name from emoji
   * @param {string} emoji - Emoji character
   * @returns {string|null} Icon name or null if not found
   */
  function getIconFromEmoji(emoji) {
    return emojiToIconMap[emoji] || null;
  }

  /**
   * Auto-replace all emojis with Lucide icons
   * @param {HTMLElement} container - Container to search in (default: document.body)
   */
  function autoReplaceEmojis(container = document.body) {
    // ⚠️ كان ريجيكس **واحد بفلاج g** بيتستعمل في `.test()` و`.match()` مع
    //    بعض. `.test()` على ريجيكس عام بيحتفظ بـ`lastIndex` بين النداءات،
    //    فالعقدة اللي بعدها بتبدأ الفحص من نصها وترجع false غلط. **مقيس**:
    //    ٦ نصوص كلها فيها إيموجي → true,false,true,false,true,false —
    //    نص الإيموجي في الصفحة ماكانش بيتحوّل أصلًا، بالتناوب.
    //    الحل: واحد للفحص من غير g، وواحد عام للاستخراج.
    const EMOJI_SRC = '[\\u{1F300}-\\u{1F9FF}]|[\\u{2600}-\\u{26FF}]|[\\u{2700}-\\u{27BF}]|[\\u{1F600}-\\u{1F64F}]|[\\u{1F680}-\\u{1F6FF}]|[\\u{1F1E0}-\\u{1F1FF}]';
    const emojiTest = new RegExp(EMOJI_SRC, 'u');    // بلا g — عشان .test() تبقى بلا ذاكرة
    const emojiAll  = new RegExp(EMOJI_SRC, 'gu');   // بـg — عشان .match() تجيب الكل

    // Find text nodes containing emojis
    const walker = document.createTreeWalker(
      container,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) => {
          return emojiTest.test(node.textContent)
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT;
        }
      }
    );

    const nodesToReplace = [];
    let node;

    while (node = walker.nextNode()) {
      nodesToReplace.push(node);
    }

    nodesToReplace.forEach(textNode => {
      const text = textNode.textContent;
      const matches = text.match(emojiAll);
      if (!matches) return;

      // ⚠️ كانت لوب بتعمل `replaceChild` **جوه** كل تكرار: أول إيموجي
      //    بيشيل العقدة من الشجرة، وتاني تكرار بينده `textNode.parentNode`
      //    وهي بقت null → TypeError. وكمان كل تكرار بيبني من `text`
      //    الأصلي فبيدهس تحويل اللي قبله. دلوقتي تحويل واحد لكل عقدة
      //    بيغطي كل الإيموجيهات المعروفة مرة واحدة.
      let html = null;
      matches.forEach(emoji => {
        const iconName = getIconFromEmoji(emoji);
        if (!iconName) return;   // إيموجي مالوش أيقونة بيفضل زي ما هو
        html = (html === null ? text : html).split(emoji).join(`<i data-lucide="${iconName}"></i>`);
      });

      if (html !== null && textNode.parentNode) {
        const span = document.createElement('span');
        span.innerHTML = html;
        textNode.parentNode.replaceChild(span, textNode);
      }
    });

    // Re-initialize icons
    refreshIcons(container);
  }

  // Initialize on DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLucideIcons);
  } else {
    initLucideIcons();
  }

  // Expose globally
  window.LucideInit = {
    init: initLucideIcons,
    refresh: refreshIcons,
    createIcon: createIcon,
    replaceEmoji: replaceEmoji,
    getIconFromEmoji: getIconFromEmoji,
    autoReplaceEmojis: autoReplaceEmojis,
    emojiToIconMap: emojiToIconMap
  };

  // Also expose as global function for convenience
  window.refreshLucideIcons = refreshIcons;

})();

