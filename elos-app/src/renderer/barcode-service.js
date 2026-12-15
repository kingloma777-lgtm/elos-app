// ═══════════════════════════════════════════════════════════════════════════════
// 🏷️ ELOS UNIFIED BARCODE SERVICE V6.0 - Thermal-Safe Barcode Pipeline
// ═══════════════════════════════════════════════════════════════════════════════
//
// 📋 PURPOSE:
// This is the SINGLE SOURCE OF TRUTH for all barcode operations in the application.
// Both Inventory and POS print flows MUST delegate to this service.
//
// 🔧 KEY FEATURES:
// - Unified barcode format decision (CODE128 vs EAN-13)
// - Thermal-safe rendering for 203 DPI printers (XPrinter 233B)
// - Centralized printer profiles (FULL 38×25mm, SPLIT 38×12mm)
// - Guaranteed quiet zones and module widths for reliable scanning
// - NO CSS scaling - pixel-perfect output only
//
// 🔒 BARCODE POLICY (STRICT):
// - 4-6 digits (numeric only): CODE128 with thermal-safe settings
// - 12 digits: Calculate check digit → EAN-13
// - 13 digits: Validate check digit → EAN-13 if valid, CODE128 + warning if invalid
// - Other: CODE128 fallback
//
// 🖨️ THERMAL PRINTING REQUIREMENTS (203 DPI):
// - Module width: >= 2.4px (ensures bars print cleanly)
// - Quiet zone: >= 10 modules (prevents edge clipping)
// - Bar height: FULL >= 32px, SPLIT >= 20px
// - Background: MUST be white (#FFFFFF), never transparent
// - Bars: Pure black (#000000) with crisp edges
// - NO CSS max-width scaling - renders at exact pixel size
//
// ═══════════════════════════════════════════════════════════════════════════════

// Logger fallback - safe usage without conflicts
(function() {
  if (typeof window.Logger === 'undefined') {
    window.Logger = {
      log: console.log,
      warn: console.warn,
      error: console.error,
      debug: () => {},
      info: console.info
    };
  }
})();
var Logger = window.Logger;

// 🔢 صيغة الأرقام في الباركود والملصقات (نفس إعداد invoiceDigits بتاع الفواتير):
//    «arabic» → الأرقام المطبوعة تحت الباركود وعلى الملصق (السعر، الكود، التاريخ،
//    التليفون) تطلع ٠-٩. الخطوط نفسها مابتتأثرش — القارئ بيقرا الخطوط مش النص.
//    نفس قاعدة receipt-builder.js: الرقم اللازق في حرف لاتيني (Y100 · 128GB) بيفضل زي ما هو.
(function () {
  var AR = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  function arabicMode() {
    try { return JSON.parse(localStorage.getItem('appSettings') || '{}').invoiceDigits === 'arabic'; }
    catch (e) { return false; }
  }
  function toArabic(text) {
    return String(text).replace(/[0-9]+(?:[.,][0-9]+)*/g, function (m, off, s) {
      if (/[A-Za-z]/.test(s.charAt(off - 1)) || /[A-Za-z]/.test(s.charAt(off + m.length))) return m;
      return m.replace(/[0-9]/g, function (d) { return AR[d.charCodeAt(0) - 48]; });
    });
  }
  // نص الـ<text> جوه SVG الباركود (الرقم اللي JsBarcode بيكتبه تحت الخطوط)
  function svgText(svg) {
    return String(svg).replace(/(<text\b[^>]*>)([^<]*)(<\/text>)/gi, function (m, a, t, b) { return a + toArabic(t) + b; });
  }
  window.ElosPrintDigits = {
    arabicMode: arabicMode,
    toArabic: toArabic,
    // SVG باركود جاهز
    svg: function (svg) { return arabicMode() ? svgText(svg) : svg; },
    // HTML ملصق كامل (نصوص + SVG) — للمسارات اللي بتبني الملصق بنفسها
    html: function (html) {
      if (!arabicMode() || typeof html !== 'string') return html;
      var PROTECT = /(<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>|<!--[\s\S]*?-->|<[^>]*>)/gi;
      return html.split(PROTECT).map(function (seg, i) {
        if (!seg) return seg;
        if (i % 2 === 1) return /^<svg/i.test(seg) ? svgText(seg) : seg;
        return seg.split(/(&#?[a-zA-Z0-9]+;)/g).map(function (t, j) { return j % 2 === 1 ? t : toArabic(t); }).join('');
      }).join('');
    },
    // عنصر DOM (الملصق قبل ما يتحوّل لنص) — كل عقد النص بما فيها نص الـSVG
    node: function (el) {
      if (!arabicMode() || !el || typeof document === 'undefined') return el;
      var w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      var n;
      while ((n = w.nextNode())) {
        var p = n.parentNode && n.parentNode.nodeName;
        if (p === 'STYLE' || p === 'SCRIPT') continue;
        n.nodeValue = toArabic(n.nodeValue);
      }
      return el;
    }
  };
})();

/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * 🎯 BARCODE SERVICE V6.0 - Unified Thermal-Safe Barcode System
 * ═══════════════════════════════════════════════════════════════════════════════
 */
const BarcodeService = {
  // ═══════════════════════════════════════════════════════════════════════════════
  // 📊 VERSION & METADATA
  // ═══════════════════════════════════════════════════════════════════════════════
  VERSION: '6.0.0',
  BUILD_DATE: '2026-01-09',

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🖨️ PRINTER PROFILES (XPrinter 233B @ 203 DPI)
  // ═══════════════════════════════════════════════════════════════════════════════
  //
  // WHY THESE VALUES:
  // - 203 DPI = 8 dots per mm
  // - 38mm width = 304 dots ≈ 144px at typical browser/print scaling
  // - Module width of 2.4px ensures thermal head can reliably print each bar
  // - Quiet zones of 10+ modules prevent scanner edge detection issues
  // - Heights chosen to fit label while maintaining scan reliability
  //
  PRINTER_PROFILES: {
    // Full label: 38×25mm - IMPROVED VERSION with larger fonts and better space utilization
    FULL: {
      name: 'FULL',
      description: '38×25mm full label',
      labelWidthMM: 38,
      labelHeightMM: 25,
      labelWidthPx: 140,      // Slightly smaller to ensure fit
      labelHeightPx: 90,      // Slightly smaller to ensure fit
      barcodeWidthPx: 100,    // Reduced to fit long codes (12 digits)
      barcodeHeightPx: 26,    // Slightly smaller barcode height
      moduleWidthPx: 1.2,     // Thinner bars for long codes (CODE128 12-digit)
      marginPx: 4,            // Smaller quiet zone
      fontSize: 9,            // Increased barcode text (was 7)
      textMarginPx: 1,        // Gap between bars and text
      shopNameSize: 10,       // Increased shop name font (was 7)
      productSize: 11,        // Increased product info font (was 7) - CRITICAL for readability
      priceSize: 10,          // Increased price font (was 7)
      padding: 2              // Slightly increased padding (was 1)
    },
    // Split label: 38×12mm (half height, 2 labels per physical label)
    SPLIT: {
      name: 'SPLIT',
      description: '38×12mm split label (2 per label)',
      labelWidthMM: 38,
      labelHeightMM: 12,
      labelWidthPx: 140,      // Same width as FULL
      labelHeightPx: 44,      // Half of FULL height
      barcodeWidthPx: 100,    // Reduced to fit long codes
      barcodeHeightPx: 20,    // Smaller for split
      moduleWidthPx: 1.2,     // Thinner bars for long codes
      marginPx: 3,            // Minimal quiet zone
      fontSize: 8,            // Increased font for compact label (was 6)
      textMarginPx: 1,
      shopNameSize: 7,        // Increased shop name (was 5)
      infoSize: 8,            // Increased product info font (was 6)
      priceSize: 7,           // Increased price (was 5)
      padding: 1
    },
    // 🏷️ Large repair label: 60×40mm (4×6 cm stock) — كل القياسات مضروبة في ~1.58
    // بيتفعّل فقط لملصقات الصيانة لما يكون repairLabelSize = '60x40' في الإعدادات
    FULL_LARGE: {
      name: 'FULL_LARGE',
      description: '60×40mm large repair label',
      labelWidthMM: 60,
      labelHeightMM: 40,
      labelWidthPx: 221,      // 140 × 1.58
      labelHeightPx: 144,     // 90 × 1.6
      barcodeWidthPx: 180,    // باركود أعرض = قراءة أسهل من بعيد
      barcodeHeightPx: 46,
      moduleWidthPx: 2.0,     // بارات أعرض — أأمن على الرأس الحراري
      marginPx: 7,
      fontSize: 14,
      textMarginPx: 2,
      shopNameSize: 15,
      productSize: 17,
      priceSize: 15,
      padding: 4
    },
    // Split على الاستيكر الكبير: 60×20mm (نصف اللابل)
    SPLIT_LARGE: {
      name: 'SPLIT_LARGE',
      description: '60×20mm split large label (2 per label)',
      labelWidthMM: 60,
      labelHeightMM: 20,
      labelWidthPx: 221,
      labelHeightPx: 70,
      barcodeWidthPx: 160,
      barcodeHeightPx: 32,
      moduleWidthPx: 1.9,
      marginPx: 5,
      fontSize: 12,
      textMarginPx: 2,
      shopNameSize: 11,
      infoSize: 12,
      priceSize: 11,
      padding: 2
    }
  },

  /**
   * 🏷️ يختار البروفايل حسب نوع الملصق وإعداد مقاس ملصق الصيانة.
   * ملصقات الصيانة بس هي اللي بتتبع الإعداد — باركود المنتجات/المخزن يفضل 38×25 ثابت
   * لأن الشغلانتين ممكن يبقى ليهم رول مختلف.
   * @param {String} baseProfile - 'FULL' | 'SPLIT'
   * @param {String} type - نوع العنصر ('repair' = تذكرة صيانة)
   * @returns {String} اسم البروفايل النهائي
   */
  resolveProfileName(baseProfile, type) {
    if (type !== 'repair') return baseProfile;
    let size = '38x25';
    try {
      size = (JSON.parse(localStorage.getItem('appSettings') || '{}').repairLabelSize) || '38x25';
    } catch (_) { /* إعدادات تالفة — نرجع للمقاس العادي */ }
    if (size !== '60x40') return baseProfile;
    return baseProfile === 'SPLIT' ? 'SPLIT_LARGE' : 'FULL_LARGE';
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 📏 BARCODE FORMAT DECISION TABLE
  // ═══════════════════════════════════════════════════════════════════════════════
  //
  // | Length | Content     | Action                                    | Format  |
  // |--------|-------------|-------------------------------------------|---------|
  // | 4-6    | Numeric     | Use CODE128 (thermal-safe settings)       | CODE128 |
  // | 12     | Numeric     | Calculate check digit, generate EAN-13    | EAN13   |
  // | 13     | Numeric     | Validate check digit                      | EAN13/CODE128 |
  // | Other  | Any         | Fallback to CODE128                       | CODE128 |
  //
  BARCODE_RANGES: {
    device: { min: 10000, max: 19999, digits: 5 },
    device_legacy: { min: 1000, max: 4999, digits: 4 },
    accessory: { min: 50000, max: 89999, digits: 5 },
    accessory_legacy: { min: 100000, max: 999999, digits: 6 }
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🔧 CONFIGURATION
  // ═══════════════════════════════════════════════════════════════════════════════
  config: {
    // Printer settings
    printer: {
      name: 'XPrinter 233B',
      dpi: 203
    },
    // Barcode generation defaults
    generation: {
      startFrom: 1000000001,
      prefix: '',
      suffix: '',
      length: 10,
      type: 'numeric'
    },
    // EAN-13 prefixes for legacy support
    ean13: {
      prefixes: {
        device: '2',
        accessory: '3',
        repair: '4'
      }
    },
    // Device barcode ranges (short codes)
    devices: {
      enabled: true,
      minCode: 10000,
      maxCode: 19999,
      legacyMinCode: 1000,
      legacyMaxCode: 4999,
      format: 'NUMERIC',
      autoGenerate: true
    },
    // Accessory barcode ranges (short codes)
    accessories: {
      enabled: true,
      minCode: 50000,
      maxCode: 89999,
      legacyMinCode: 100000,
      legacyMaxCode: 999999,
      format: 'NUMERIC',
      autoGenerate: true
    },
    // Printing defaults
    printing: {
      defaultCopies: 1,
      defaultLabelType: 'single',
      showPrice: true,
      showShopName: true
    }
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🎯 CORE API: getPrintableCode(item, options)
  // ═══════════════════════════════════════════════════════════════════════════════
  /**
   * Extract the best barcode to print from an item.
   * Priority: short_code > barcode > code
   *
   * @param {Object} item - The item (device, accessory, etc.)
   * @param {Object} options - { type: 'device'|'accessory', preferShort: true }
   * @returns {String} The barcode string to use for printing
   */
  getPrintableCode(item, options = {}) {
    if (!item) return '';

    const { type = 'device', preferShort = true } = options;

    // 🏷️ ملصق الصنف: كود 9xxxxxx (7 خانات) — بيتطبع زي ما هو (م2)
    if (item.sku_code && /^9\d{6}$/.test(String(item.sku_code).trim())) {
      return String(item.sku_code).trim();
    }

    // Determine expected digit count based on type
    // النظام الموحد: أجهزة 100000-499999 (6 أرقام)، إكسسوارات 500000-899999 (6 أرقام)
    const isAccessory = type === 'accessory';
    const expectedDigits = 6; // New unified system uses 6 digits

    // Regex patterns for validation - support both old (4-5 digit) and new (6 digit) formats
    const shortCodeRegex = isAccessory ? /^\d{4,6}$/ : /^\d{4,6}$/;

    // Priority 1: short_code
    if (item.short_code) {
      const rawCode = String(item.short_code).trim();

      // Handle legacy DV format - return as-is for POS scanning compatibility
      if (/^DV\d{6}$/i.test(rawCode)) {
        Logger.debug(`[BARCODE] Using DV short_code: ${rawCode}`);
        return rawCode.toUpperCase();
      }

      const cleaned = rawCode.replace(/[^0-9]/g, '');
      if (cleaned.length > 0 && shortCodeRegex.test(cleaned)) {
        Logger.debug(`[BARCODE] Using short_code: ${cleaned}`);
        return cleaned;
      }
      // Pad if too short
      if (cleaned.length > 0 && cleaned.length < expectedDigits) {
        const padded = cleaned.padStart(expectedDigits, '0');
        if (shortCodeRegex.test(padded)) {
          Logger.debug(`[BARCODE] Using padded short_code: ${padded}`);
          return padded;
        }
      }
    }

    // Priority 2: barcode
    if (item.barcode) {
      const cleaned = String(item.barcode).replace(/[^0-9]/g, '').trim();
      if (cleaned.length > 0) {
        // If it matches short code pattern, use it
        if (shortCodeRegex.test(cleaned)) {
          Logger.debug(`[BARCODE] Using barcode as short: ${cleaned}`);
          return cleaned;
        }
        // For legacy EAN-13 or other long codes, use as-is
        if (cleaned.length >= 4) {
          Logger.debug(`[BARCODE] Using barcode: ${cleaned}`);
          return cleaned;
        }
      }
    }

    // Priority 3: code
    if (item.code) {
      const cleaned = String(item.code).replace(/[^0-9]/g, '').trim();
      if (cleaned.length > 0) {
        if (shortCodeRegex.test(cleaned)) {
          Logger.debug(`[BARCODE] Using code as short: ${cleaned}`);
          return cleaned;
        }
        if (cleaned.length >= 4) {
          Logger.debug(`[BARCODE] Using code: ${cleaned}`);
          return cleaned;
        }
      }
    }

    // Priority 4: imei (for repairs/tickets - may be alphanumeric like R-202601-000008)
    if (item.imei) {
      // For repair tickets, clean and use the numeric part
      const cleaned = String(item.imei).replace(/[^0-9]/g, '').trim();
      if (cleaned.length >= 4) {
        Logger.debug(`[BARCODE] Using imei: ${cleaned}`);
        return cleaned;
      }
    }

    Logger.warn(`[BARCODE] No valid code found for item:`, item.id || item.name || item);
    return '';
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🎯 CORE API: decideFormat(code)
  // ═══════════════════════════════════════════════════════════════════════════════
  /**
   * Decide the optimal barcode format based on code content.
   * Implements the strict policy from the decision table.
   *
   * @param {String} code - The barcode string
   * @returns {Object} { format: 'CODE128'|'EAN13', normalizedCode: String, notes: String[] }
   */
  decideFormat(code) {
    const result = {
      format: 'CODE128',
      normalizedCode: '',
      notes: [],
      isValid: false
    };

    if (!code) {
      result.notes.push('Empty code provided');
      return result;
    }

    // Clean the code - only digits
    const cleanCode = String(code).replace(/[^0-9]/g, '').trim();

    if (!cleanCode || cleanCode.length === 0) {
      result.notes.push('No numeric content in code');
      return result;
    }

    result.normalizedCode = cleanCode;
    result.isValid = true;

    const len = cleanCode.length;

    // POLICY: 4-6 digit numeric codes → CODE128 (thermal-safe)
    if (len >= 4 && len <= 6 && /^\d+$/.test(cleanCode)) {
      result.format = 'CODE128';
      result.notes.push(`Short numeric code (${len} digits): using CODE128 for thermal reliability`);
      return result;
    }

    // POLICY: 12 digits → Use CODE128 for thermal reliability (EAN-13 often doesn't scan well)
    // Previously used EAN-13 but thermal printers have issues with it
    if (len === 12 && /^\d+$/.test(cleanCode)) {
      result.format = 'CODE128';
      result.notes.push(`12-digit code: using CODE128 for thermal reliability`);
      return result;
    }

    // POLICY: 13 digits → Validate check digit
    if (len === 13 && /^\d+$/.test(cleanCode)) {
      const code12 = cleanCode.substring(0, 12);
      const providedCheck = parseInt(cleanCode[12], 10);
      const calculatedCheck = this.calculateEAN13CheckDigit(code12);

      if (providedCheck === calculatedCheck) {
        result.format = 'EAN13';
        result.notes.push(`13-digit code: valid EAN-13 (check digit ${providedCheck} correct)`);
      } else {
        // POLICY: Invalid check digit → fallback to CODE128 + warning
        result.format = 'CODE128';
        result.notes.push(`⚠️ 13-digit code: INVALID EAN-13 check digit (expected ${calculatedCheck}, got ${providedCheck}). Using CODE128 fallback.`);
        Logger.warn(`[BARCODE] EAN-13 check digit mismatch for ${cleanCode}: expected ${calculatedCheck}, got ${providedCheck}`);
      }
      return result;
    }

    // POLICY: All other cases → CODE128 fallback
    result.format = 'CODE128';
    result.notes.push(`${len}-digit code: using CODE128 (default fallback)`);
    return result;
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🎯 CORE API: renderBarcodeSVG(code, options)
  // ═══════════════════════════════════════════════════════════════════════════════
  /**
   * Render a thermal-safe barcode SVG.
   * Uses JsBarcode with carefully tuned settings for 203 DPI thermal printers.
   *
   * CRITICAL THERMAL PRINTING REQUIREMENTS:
   * - White background (not transparent) - thermal paper is white
   * - Black bars (#000000) with crisp edges
   * - Module width >= 2.4px for thermal head resolution
   * - Quiet zone >= 10 modules to prevent edge clipping
   * - NO CSS scaling - exact pixel output
   *
   * @param {String} code - The barcode string
   * @param {Object} options - { labelProfile: 'FULL'|'SPLIT', showText: true }
   * @returns {String} SVG string
   */
  renderBarcodeSVG(code, options = {}) {
    const { labelProfile = 'FULL', showText = true } = options;
    // options.profile: مقاسات جاهزة (مصمّم الملصق) بدل بروفايل باسمه
    const profile = options.profile || this.PRINTER_PROFILES[labelProfile] || this.PRINTER_PROFILES.FULL;

    // Decide format
    const decision = this.decideFormat(code);
    if (!decision.isValid) {
      Logger.error('[BARCODE] Cannot render invalid code:', code, decision.notes);
      return this._createErrorSVG('Invalid Code', profile.barcodeWidthPx, profile.barcodeHeightPx);
    }

    const codeToRender = decision.normalizedCode;
    const format = decision.format;

    Logger.log(`[BARCODE] Rendering ${format}: "${codeToRender}" (profile: ${labelProfile})`);
    decision.notes.forEach(note => Logger.debug(`[BARCODE] ${note}`));

    // Check JsBarcode availability
    if (typeof JsBarcode === 'undefined') {
      Logger.error('[BARCODE] CRITICAL: JsBarcode library not loaded!');
      return this._createErrorSVG('JsBarcode Missing', profile.barcodeWidthPx, profile.barcodeHeightPx);
    }

    // Create temporary SVG element
    const svgNS = "http://www.w3.org/2000/svg";
    const tempSvg = document.createElementNS(svgNS, "svg");

    try {
      // ═══════════════════════════════════════════════════════════════
      // 🔥 THERMAL-SAFE JSBARCODE OPTIONS
      // ═══════════════════════════════════════════════════════════════
      // These values are CRITICAL for reliable scanning on budget scanners
      // with thermal-printed labels at 203 DPI.
      //
      // width: Module width in pixels. 2.4px is the minimum safe value.
      //        Lower values cause bars to merge on thermal printers.
      //
      // height: Bar height. Must be >= 20px for reliable scanning.
      //         Higher is better, but constrained by label size.
      //
      // margin: Quiet zone in pixels. MUST be >= 10 modules.
      //         Scanners need clear space to detect barcode edges.
      //
      // background: MUST be white (#ffffff), never transparent.
      //             Thermal paper is white; transparent causes issues.
      //
      // lineColor: MUST be pure black (#000000) for maximum contrast.
      //
      // flat: true - No rounded corners. Crisp thermal edges only.
      //
      const jsOptions = {
        format: format,
        width: profile.moduleWidthPx,
        height: profile.barcodeHeightPx,
        displayValue: showText,
        fontSize: profile.fontSize,
        textMargin: profile.textMarginPx,
        margin: profile.marginPx,
        background: "#ffffff",     // THERMAL-SAFE: explicit white background
        lineColor: "#000000",      // THERMAL-SAFE: pure black bars
        textPosition: "bottom",
        textAlign: "center",
        flat: true                 // THERMAL-SAFE: no rounded corners
      };

      JsBarcode(tempSvg, codeToRender, jsOptions);

      // ═══════════════════════════════════════════════════════════════
      // 🔧 POST-PROCESSING: Ensure thermal-safe attributes
      // ═══════════════════════════════════════════════════════════════
      // JsBarcode generates correct SVG, but we reinforce attributes
      // to prevent any CSS or external interference.

      // Ensure SVG has explicit dimensions (no CSS scaling!)
      const svgWidth = tempSvg.getAttribute('width');
      const svgHeight = tempSvg.getAttribute('height');

      // Add data attributes for QA/debugging
      tempSvg.setAttribute('data-barcode-service', 'v6.0');
      tempSvg.setAttribute('data-format', format);
      tempSvg.setAttribute('data-code', codeToRender);
      tempSvg.setAttribute('data-profile', labelProfile);
      tempSvg.setAttribute('data-module-width', profile.moduleWidthPx);
      tempSvg.setAttribute('data-margin', profile.marginPx);

      // Ensure all rect elements (bars) have explicit black fill
      // This prevents CSS from overriding bar colors
      const bars = tempSvg.querySelectorAll('rect');
      bars.forEach((rect, idx) => {
        const fill = rect.getAttribute('fill');
        // Only modify bar rects (black), not background rect (white)
        if (fill === '#000000' || fill === '#000' || fill === 'black') {
          rect.setAttribute('fill', '#000000');
          rect.setAttribute('fill-opacity', '1');
          // DO NOT add stroke to bars - it can widen them and affect scanning
        }
        // Ensure background rect stays white
        if (fill === '#ffffff' || fill === '#fff' || fill === 'white') {
          rect.setAttribute('fill', '#ffffff');
          rect.setAttribute('fill-opacity', '1');
        }
      });

      // Ensure text is black
      const texts = tempSvg.querySelectorAll('text');
      texts.forEach(text => {
        text.setAttribute('fill', '#000000');
      });

      // Get final SVG string
      let svgContent = tempSvg.outerHTML;

      // Validate output
      if (!svgContent || typeof svgContent !== 'string' || svgContent.length < 50) {
        Logger.error('[BARCODE] SVG generation produced invalid output');
        return this._createErrorSVG('SVG Error', profile.barcodeWidthPx, profile.barcodeHeightPx);
      }

      Logger.debug(`[BARCODE] Generated SVG: ${svgWidth}x${svgHeight}px, format=${format}`);
      return window.ElosPrintDigits.svg(svgContent);

    } catch (error) {
      Logger.error('[BARCODE] JsBarcode error:', error);
      return this._createErrorSVG(error.message || 'Render Error', profile.barcodeWidthPx, profile.barcodeHeightPx);
    }
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🎯 CORE API: renderLabelHTML(item, options)
  // ═══════════════════════════════════════════════════════════════════════════════
  /**
   * Render a complete label with barcode, product info, and optional price.
   *
   * @param {Object} item - The item to create a label for
   * @param {Object} options - { labelProfile, showPrice, showShopName, type }
   * @returns {HTMLElement|String} The label element or HTML string
   */
  renderLabelHTML(item, options = {}) {
    const {
      labelProfile = 'FULL',
      showShopName = true,
      type = 'device',
      returnString = false
    } = options;
    
    // CRITICAL FIX: Don't use default value for showPrice in destructuring
    // This ensures that false values are respected
    const showPrice = options.showPrice !== undefined ? Boolean(options.showPrice) : true;
    Logger.log('[BARCODE] renderLabelHTML - options.showPrice:', options.showPrice, 'final showPrice:', showPrice, 'labelProfile:', labelProfile);

    // 🏷️ ملصقات الصيانة ممكن تتحوّل للمقاس الكبير حسب الإعدادات
    const resolvedProfile = this.resolveProfileName(labelProfile, type);
    const profile = this.PRINTER_PROFILES[resolvedProfile] || this.PRINTER_PROFILES.FULL;
    const isSplit = resolvedProfile === 'SPLIT' || resolvedProfile === 'SPLIT_LARGE';

    // 🎨 تصميم المستخدم (مصمّم الملصق) — ملصق المنتجات العادي بس.
    //    options.layout بيغلب المحفوظ (المعاينة الحية في الإعدادات).
    if (!isSplit && type !== 'repair') {
      const layout = options.layout !== undefined ? this.normalizeLabelLayout(options.layout) : this.getLabelLayout();
      if (layout) return this.renderLayoutLabel(item, layout, { ...options, showPrice });
    }

    if (isSplit) {
      Logger.log('[BARCODE] renderLabelHTML - Rendering SPLIT label with showPrice:', showPrice);
      return this._renderSplitLabel(item, { ...options, showPrice, profile, resolvedProfile });
    }

    Logger.log('[BARCODE] renderLabelHTML - Rendering FULL label with showPrice:', showPrice);
    return this._renderFullLabel(item, { ...options, showPrice, profile, resolvedProfile });
  },

  /**
   * Render a full-size label (38×25mm)
   * @private
   */
  _renderFullLabel(item, options) {
    const { profile, showShopName = true, type = 'device', returnString = false } = options;
    // CRITICAL FIX: Explicitly check showPrice - don't use default value in destructuring
    // If showPrice is explicitly false, respect it. Otherwise default to true.
    // This ensures the checkbox in the modal works correctly
    const showPrice = options.showPrice !== undefined ? Boolean(options.showPrice) : true;
    Logger.log('[BARCODE] _renderFullLabel - showPrice from options:', options.showPrice, 'final showPrice:', showPrice, 'price:', item.expected_price || item.sell_price || item.sale_price || item.price);

    const shopName = showShopName ? this.getShopName() : '';
    const code = this.getPrintableCode(item, { type });
    // Generate barcode WITHOUT text - we'll add code + battery manually below
    const barcodeSVG = code ? this.renderBarcodeSVG(code, { labelProfile: options.resolvedProfile || 'FULL', showText: false }) : '';

    // Extract item properties
    const model = item.model || item.name || item.type || '';
    // 🧵 الماكينة مالهاش سعة — نوعها (صناعي/أوفرلوك) مكانها. NULL في الموبايل فزي ما هو
    const storage = item.storage || item.machine_category || '';
    const color = item.color || '';
    const ram = item.ram || '';

    // Determine device type for conditional display
    const deviceType = (item.type || '').toLowerCase();
    const isAppleDevice = deviceType.includes('apple') || deviceType.includes('iphone') || deviceType.includes('ipad') || deviceType.includes('ابل') || deviceType.includes('ايفون') || deviceType.includes('ايباد');

    // Battery only shown for Apple devices (iPhone, iPad, etc.)
    // FIX: battery_health can be 0, so check for undefined/null explicitly
    let battery = null;
    if (isAppleDevice) {
      if (item.battery_health !== undefined && item.battery_health !== null && item.battery_health !== '') {
        battery = item.battery_health;
      } else if (item.battery !== undefined && item.battery !== null && item.battery !== '') {
        battery = item.battery;
      }
    }
    // 🔁 دورات الشحن (M187) — أبل بس، ورقم > 0 (الفاضي/0 = الملصق زي ما هو بالظبط)
    const cycles = isAppleDevice ? this.labelCycles(item) : null;
    const price = item.expected_price || item.sell_price || item.sale_price || item.price || 0;
    const condition = item.condition || '';

    // Build product text based on device type:
    // Apple devices: Model + Storage + Color (Battery shown next to barcode number)
    // Android/Other: Model + Storage + Color (RAM shown next to barcode number)
    // NOTE: RAM is displayed next to barcode number, not in product text
    const productParts = [model, storage, color].filter(Boolean);
    const productText = productParts.join(' | ');

    // Create label element
    const label = document.createElement('div');
    label.className = 'barcode-label barcode-label-single barcode-label-thermal-safe';

    // CRITICAL: Use exact pixel dimensions, overflow HIDDEN to prevent spilling
    // IMPROVED: Better space utilization with tighter spacing
    label.style.cssText = `
      width: ${profile.labelWidthPx}px;
      height: ${profile.labelHeightPx}px;
      max-width: ${profile.labelWidthPx}px;
      max-height: ${profile.labelHeightPx}px;
      background: #ffffff;
      padding: ${profile.padding}px;
      font-family: Arial, sans-serif;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-start;
      overflow: hidden;
      color: #000000;
      gap: 2px;
    `;

    // Header: Shop name + Price - IMPROVED: Price next to shop name (like split label)
    if (shopName || showPrice) {
      const header = document.createElement('div');
      header.style.cssText = `
        width: 100%;
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 4px;
        font-size: ${profile.shopNameSize}px;
        font-weight: bold;
        color: #000000;
        border-bottom: 1px solid #000000;
        padding-bottom: 2px;
        margin-bottom: 3px;
        flex-shrink: 0;
        line-height: 1.2;
        overflow: hidden;
      `;
      
      // Left: Shop name - IMPROVED: Prevent overflow
      if (shopName) {
        const shopNameSpan = document.createElement('span');
        shopNameSpan.style.cssText = `
          text-align: right;
          direction: rtl;
          flex: 1;
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        `;
        shopNameSpan.textContent = shopName;
        header.appendChild(shopNameSpan);
      } else {
        // Empty span to push price to the right if no shop name
        const emptySpan = document.createElement('span');
        emptySpan.style.cssText = 'flex: 1;';
        header.appendChild(emptySpan);
      }
      
      // Right: Price (if showPrice is true)
      if (showPrice) {
        const priceSpan = document.createElement('span');
        priceSpan.style.cssText = `
          font-size: ${this.priceFontSize(profile)}px;
          font-weight: bold;
          border: 1px solid #000000;
          padding: 1px 3px;
          background: #ffffff;
          color: #000000;
          white-space: nowrap;
          direction: ltr;
          flex-shrink: 0;
        `;
        const displayPrice = price > 0 ? price : 0;
        priceSpan.textContent = this.formatPrice(displayPrice);
        header.appendChild(priceSpan);
      }
      label.appendChild(header);
    }

    // Barcode container - IMPROVED: More compact spacing
    const barcodeDiv = document.createElement('div');
    barcodeDiv.style.cssText = `
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      flex-shrink: 0;
      width: 100%;
      overflow: visible;
      background: #ffffff;
      margin: 2px 0;
    `;

    if (barcodeSVG) {
      barcodeDiv.innerHTML = barcodeSVG;

      // Add code + battery text below barcode bars
      const barcodeTextDiv = document.createElement('div');
      barcodeTextDiv.style.cssText = `
        width: 100%;
        display: flex;
        justify-content: center;
        align-items: center;
        gap: 6px;
        font-size: ${profile.fontSize}px;
        font-weight: bold;
        color: #000000;
        margin-top: 1px;
      `;

      // Code number
      const codeSpan = document.createElement('span');
      codeSpan.style.cssText = 'font-family: monospace; direction: ltr;';
      codeSpan.textContent = code;
      barcodeTextDiv.appendChild(codeSpan);

      // For Apple: Show Battery percentage
      // For Android/Others: Show RAM
      // NOTE: No emojis - thermal printers don't render them properly
      if (isAppleDevice) {
        if (battery !== null) {
          const batterySpan = document.createElement('span');
          batterySpan.style.cssText = 'direction: ltr;';
          batterySpan.textContent = `B:${battery}%`;
          barcodeTextDiv.appendChild(batterySpan);
        }
        if (cycles !== null) {
          // ✂️ الوحيد اللي ينكمش لو الملصق ضاق — الكود والبطارية مايتقصّوش
          const cyclesSpan = document.createElement('span');
          cyclesSpan.style.cssText = 'direction: ltr; white-space: nowrap; overflow: hidden; min-width: 0;';
          cyclesSpan.textContent = `C:${cycles}`;
          barcodeTextDiv.appendChild(cyclesSpan);
        }
      } else {
        // Android/Others: Show RAM next to barcode
        if (ram) {
          const ramSpan = document.createElement('span');
          ramSpan.style.cssText = 'direction: ltr;';
          ramSpan.textContent = `RAM:${ram}`;
          barcodeTextDiv.appendChild(ramSpan);
        }
      }

      barcodeDiv.appendChild(barcodeTextDiv);
    } else {
      barcodeDiv.innerHTML = `<span style="color:#999;font-size:10px;">No barcode</span>`;
    }
    label.appendChild(barcodeDiv);

    // Product info - Model + Storage
    if (productText) {
      const productDiv = document.createElement('div');
      productDiv.style.cssText = `
        width: 100%;
        text-align: center;
        font-size: ${profile.productSize}px;
        font-weight: bold;
        color: #000000;
        direction: rtl;
        flex-shrink: 0;
        line-height: 1.3;
        padding: 1px 0;
        word-wrap: break-word;
        overflow-wrap: break-word;
      `;
      productDiv.textContent = productText;
      label.appendChild(productDiv);
    }


    window.ElosPrintDigits.node(label);
    return returnString ? label.outerHTML : label;
  },

  /**
   * Render split label - TWO barcodes on ONE 38×25mm sticker
   * The sticker is divided into top half and bottom half
   * @private
   */
  _renderSplitLabel(item, options) {
    const { profile, type = 'device', returnString = false, showPrice = false } = options;
    const fullProfile = this.PRINTER_PROFILES.FULL;

    // 🏷️ النص والباركود لكل نص على حدة — النصين ممكن يكونوا لصنفين مختلفين
    //    (لما عدد القطع فردي وبنكمّل الملصق بالصنف اللي بعده) أو النص التاني فاضي.
    const halfDataFor = (it) => {
      const code = this.getPrintableCode(it, { type });
      const barcodeSVG = code ? this.renderBarcodeSVG(code, { labelProfile: options.resolvedProfile || 'SPLIT', showText: true }) : '';
      const model = it.model || it.name || it.type || '';
      const storage = it.storage || it.machine_category || '';
      const color = it.color || '';
      const price = it.expected_price || it.sell_price || it.sale_price || it.price || 0;
      const deviceType = (it.type || '').toLowerCase();
      const isAppleDevice = deviceType.includes('apple') || deviceType.includes('iphone') || deviceType.includes('ipad') || deviceType.includes('ابل') || deviceType.includes('ايفون') || deviceType.includes('ايباد');
      const battery = isAppleDevice ? (it.battery_health || it.battery || '') : '';
      // Apple: Model Storage Color B:Battery% — Android/Other: Model Storage Color
      // NOTE: No emojis - thermal printers don't render them properly
      let productText = [model, storage, color].filter(Boolean).join(' ');
      if (isAppleDevice && battery) productText += ` B:${battery}%`;
      // 🔁 دورات الشحن (M187) آخر حاجة، وبس لو داخلة كاملة في الـ30 حرف — رقم
      //    مقصوص (C:3 بدل C:320) أسوأ من مفيش، والموديل/السعر مايتزقّوش
      const cycles = isAppleDevice ? this.labelCycles(it) : null;
      if (cycles !== null && (productText + ` C:${cycles}`).length <= 30) productText += ` C:${cycles}`;
      productText = productText.substring(0, 30);
      return { barcodeSVG, productText, price };
    };

    // Height for each half (full label height / 2)
    const halfHeight = Math.floor(fullProfile.labelHeightPx / 2);

    // Create a half section (barcode + product name) — `it` = null → نص فاضي
    const createHalfSection = (it) => {
      const half = document.createElement('div');
      const { barcodeSVG, productText, price } = it ? halfDataFor(it) : { barcodeSVG: '', productText: '', price: 0 };
      half.style.cssText = `
        width: 100%;
        height: ${halfHeight}px;
        max-height: ${halfHeight}px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        background: #ffffff;
        box-sizing: border-box;
        padding: 1px;
      `;

      // Product name (top of half) - IMPROVED: Include price if requested
      if (productText) {
        const productDiv = document.createElement('div');
        let displayText = productText;
        // Add price to product text if showPrice is true (for split labels, we combine them)
        if (showPrice && price > 0) {
          displayText = `${productText} | ${this.formatPrice(price)}`;
        }
        productDiv.style.cssText = `
          width: 100%;
          text-align: center;
          font-size: ${profile.infoSize}px;
          font-weight: bold;
          color: #000000;
          direction: rtl;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          flex-shrink: 0;
          line-height: 1;
        `;
        productDiv.textContent = displayText;
        half.appendChild(productDiv);
      } else if (showPrice && price > 0) {
        // If no product text but showPrice is true, show price only
        const priceDiv = document.createElement('div');
        priceDiv.style.cssText = `
          width: 100%;
          text-align: center;
          font-size: ${this.priceFontSize(profile)}px;
          font-weight: bold;
          color: #000000;
          direction: rtl;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          flex-shrink: 0;
          line-height: 1;
        `;
        priceDiv.textContent = this.formatPrice(price);
        half.appendChild(priceDiv);
      }

      // Barcode
      const barcodeDiv = document.createElement('div');
      barcodeDiv.style.cssText = `
        display: flex;
        justify-content: center;
        align-items: center;
        width: 100%;
        flex-grow: 1;
        overflow: hidden;
        background: #ffffff;
      `;

      if (barcodeSVG) {
        barcodeDiv.innerHTML = barcodeSVG;
      }

      half.appendChild(barcodeDiv);
      return half;
    };

    // Main container - ONE label with TWO halves (same size as FULL)
    const label = document.createElement('div');
    label.className = 'barcode-label barcode-label-split barcode-label-thermal-safe';
    label.style.cssText = `
      width: ${fullProfile.labelWidthPx}px;
      height: ${fullProfile.labelHeightPx}px;
      max-width: ${fullProfile.labelWidthPx}px;
      max-height: ${fullProfile.labelHeightPx}px;
      background: #ffffff;
      font-family: Arial, sans-serif;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-start;
      overflow: hidden;
    `;

    // Top half
    label.appendChild(createHalfSection(item));

    // Divider line (optional visual separator)
    const divider = document.createElement('div');
    divider.style.cssText = `
      width: 90%;
      height: 1px;
      background: #cccccc;
      flex-shrink: 0;
    `;
    label.appendChild(divider);

    // Bottom half: نفس الصنف (الافتراضي) · صنف تاني (secondItem) · فاضي (secondItem === null)
    const second = options.secondItem === undefined ? item : options.secondItem;
    label.appendChild(createHalfSection(second));

    window.ElosPrintDigits.node(label);
    return returnString ? label.outerHTML : label;
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🎯 CORE API: getPrinterProfiles()
  // ═══════════════════════════════════════════════════════════════════════════════
  /**
   * Get all available printer profiles.
   *
   * @returns {Object} The PRINTER_PROFILES object
   */
  getPrinterProfiles() {
    return { ...this.PRINTER_PROFILES };
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 📊 EAN-13 HELPER FUNCTIONS
  // ═══════════════════════════════════════════════════════════════════════════════

  /**
   * Calculate EAN-13 check digit.
   * @param {String} code12 - 12 digit code without check digit
   * @returns {Number} check digit (0-9)
   */
  calculateEAN13CheckDigit(code12) {
    if (!code12 || code12.length !== 12) return 0;

    const digits = code12.split('').map(Number);
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      sum += digits[i] * (i % 2 === 0 ? 1 : 3);
    }
    return (10 - (sum % 10)) % 10;
  },

  /**
   * Validate an EAN-13 code.
   * @param {String} code13 - 13 digit EAN-13 code
   * @returns {Boolean} true if valid
   */
  validateEAN13(code13) {
    if (!code13 || code13.length !== 13 || !/^\d+$/.test(code13)) return false;

    const code12 = code13.substring(0, 12);
    const providedCheck = parseInt(code13[12], 10);
    const calculatedCheck = this.calculateEAN13CheckDigit(code12);

    return providedCheck === calculatedCheck;
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🔧 UTILITY FUNCTIONS
  // ═══════════════════════════════════════════════════════════════════════════════

  /**
   * Get shop name from settings.
   */
  getShopName() {
    try {
      const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
      return settings.companyName || ElosBrand.fallback();
    } catch (e) {
      Logger.error('[BARCODE] Error getting shop name:', e);
      return ElosBrand.fallback();
    }
  },

  /**
   * Format price for display.
   */
  // ═══════════════════════════════════════════════════════════════════════════════
  // 🎨 مصمّم الملصق (2026-11-03) — ملصق المنتجات من تصميم المستخدم
  // ═══════════════════════════════════════════════════════════════════════════════
  // التصميم صفوف، وكل صف فيه عنصر أو أكتر جنب بعض (اسم المحل، السعر، الباركود…).
  // بيتحفظ في appSettings.labelLayout (نص JSON). **مفيش تصميم محفوظ = الملصق القديم
  // بالحرف** (_renderFullLabel) — فالعملاء الحاليين مابيتغيّرلهمش حاجة.
  // بيطبّق على ملصق المنتجات العادي بس؛ المقسوم وملصق الصيانة لسه بالشكل القديم.
  //
  //   layout = { v:1, w:38, h:25, rows:[ { line:true, cells:[ {el:'shop', fs:10, b:true, al:'start'}, ... ] } ] }
  //   fs = حجم الخط على أساس ملصق 38×25 — بيتكبّر لوحده مع المقاس الأكبر.
  //   b = عريض، al = start|center|end، box = السعر في برواز، h = طول خطوط الباركود.
  LABEL_PX_PER_MM: 140 / 38,          // نفس نسبة بروفايل FULL (140px ↔ 38mm)
  LABEL_SIZES: [
    { w: 38, h: 25 }, { w: 40, h: 30 }, { w: 50, h: 25 }, { w: 50, h: 30 }, { w: 60, h: 40 }
  ],
  LABEL_ELEMENTS: {
    shop:      { name: 'اسم المحل' },
    price:     { name: 'السعر' },
    barcode:   { name: 'الباركود' },
    code:      { name: 'رقم الكود' },
    extra:     { name: 'البطارية / الرام' },
    product:   { name: 'الموديل + السعة + اللون' },
    model:     { name: 'الموديل / اسم الصنف' },
    storage:   { name: 'السعة' },
    color:     { name: 'اللون' },
    ram:       { name: 'الرام' },
    battery:   { name: 'البطارية' },
    cycles:    { name: 'دورات الشحن' },
    condition: { name: 'الحالة' }
  },
  LABEL_TEMPLATES: {
    classic: { name: 'الكلاسيك', rows: [
      { line: true, cells: [{ el: 'shop', fs: 10, b: true, al: 'start' }, { el: 'price', fs: 10, b: true, box: true, al: 'end' }] },
      { cells: [{ el: 'barcode', h: 26 }] },
      { cells: [{ el: 'code', fs: 9, b: true }, { el: 'extra', fs: 9, b: true }] },
      { cells: [{ el: 'product', fs: 11, b: true, al: 'center' }] }
    ] },
    bigPrice: { name: 'سعر كبير', rows: [
      { cells: [{ el: 'product', fs: 9, b: true, al: 'center' }] },
      { cells: [{ el: 'price', fs: 15, b: true, al: 'center' }] },
      { cells: [{ el: 'barcode', h: 22 }] },
      { cells: [{ el: 'code', fs: 8, b: true }, { el: 'extra', fs: 8, b: true }] }
    ] },
    compact: { name: 'مضغوط', rows: [
      { cells: [{ el: 'barcode', h: 32 }] },
      { cells: [{ el: 'code', fs: 9, b: true, al: 'start' }, { el: 'price', fs: 10, b: true, box: true, al: 'end' }] },
      { cells: [{ el: 'product', fs: 10, b: true, al: 'center' }] }
    ] },
    modelFirst: { name: 'الموديل أولاً', rows: [
      { cells: [{ el: 'model', fs: 12, b: true, al: 'center' }] },
      { cells: [{ el: 'storage', fs: 9, b: true }, { el: 'color', fs: 9 }, { el: 'extra', fs: 9 }] },
      { cells: [{ el: 'barcode', h: 22 }] },
      { line: false, cells: [{ el: 'code', fs: 8, al: 'start' }, { el: 'price', fs: 11, b: true, al: 'end' }] }
    ] }
  },

  /** نسخة نضيفة من التصميم (أو null لو مش صالح) — أي قيمة غريبة بترجع للافتراضي */
  normalizeLabelLayout(raw) {
    let o = raw;
    if (typeof o === 'string') { try { o = JSON.parse(o); } catch (_) { return null; } }
    if (!o || typeof o !== 'object' || !Array.isArray(o.rows)) return null;
    const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
    const AL = ['start', 'center', 'end'];
    const rows = o.rows.slice(0, 8).map(r => ({
      line: !!(r && r.line),
      cells: (r && Array.isArray(r.cells) ? r.cells : []).slice(0, 4)
        .filter(c => c && this.LABEL_ELEMENTS[c.el])
        .map(c => ({
          el: c.el,
          fs: clamp(c.fs, 5, 30, 9),
          b: !!c.b,
          al: AL.includes(c.al) ? c.al : 'center',
          box: !!c.box,
          h: clamp(c.h, 12, 80, 26)
        }))
    })).filter(r => r.cells.length);
    if (!rows.length) return null;
    return { v: 1, w: clamp(o.w, 20, 100, 38), h: clamp(o.h, 10, 80, 25), rows };
  },

  /** التصميم المحفوظ في الإعدادات (null = الملصق القديم) */
  getLabelLayout() {
    try { return this.normalizeLabelLayout(JSON.parse(localStorage.getItem('appSettings') || '{}').labelLayout); }
    catch (_) { return null; }
  },

  /** مقاسات الصفحة/الملصق للتصميم بنفس شكل PRINTER_PROFILES */
  labelLayoutProfile(layout) {
    const k = this.LABEL_PX_PER_MM;
    return {
      name: 'CUSTOM', description: `${layout.w}×${layout.h}mm custom label`,
      labelWidthMM: layout.w, labelHeightMM: layout.h,
      labelWidthPx: Math.round(layout.w * k), labelHeightPx: Math.round(layout.h * k)
    };
  },

  /** النص اللي بيظهر لكل عنصر (فاضي = العنصر مايتعرضش) */
  labelElementText(el, item, ctx) {
    const t = String(item.type || '').toLowerCase();
    const isApple = /apple|iphone|ipad|ابل|ايفون|ايباد/.test(t);
    const has = (v) => v !== undefined && v !== null && v !== '';
    const battery = has(item.battery_health) ? item.battery_health : (has(item.battery) ? item.battery : null);
    const cycles = isApple ? this.labelCycles(item) : null;   // 🔁 M187
    const COND = { new: 'جديد', used: 'مستعمل', like_new: 'كالجديد', refurbished: 'مجدد', faulty: 'به عيب' };
    switch (el) {
      case 'shop': return ctx.showShopName ? this.getShopName() : '';
      case 'price': {
        if (!ctx.showPrice) return '';
        const price = item.expected_price || item.sell_price || item.sale_price || item.price || 0;
        return this.formatPrice(price > 0 ? price : 0);
      }
      case 'code': return ctx.code || '';
      case 'extra':
        // 🔁 دورات الشحن بتتلزق بعد البطارية — التصميمات المحفوظة بتعرضها من غير تعديل
        if (isApple) return [battery !== null ? `B:${battery}%` : '', cycles !== null ? `C:${cycles}` : ''].filter(Boolean).join(' ');
        return item.ram ? `RAM:${item.ram}` : '';
      case 'product': return [item.model || item.name || item.type || '', item.storage || item.machine_category || '', item.color || ''].filter(Boolean).join(' | ');
      case 'model': return item.model || item.name || item.type || '';
      case 'storage': return item.storage || item.machine_category || '';
      case 'color': return item.color || '';
      case 'ram': return item.ram ? `RAM ${item.ram}` : '';
      case 'battery': return battery !== null ? `${battery}%` : '';
      case 'cycles': return cycles !== null ? String(cycles) : '';
      case 'condition': return COND[String(item.condition || '').toLowerCase()] || item.condition || '';
      default: return '';
    }
  },

  /** ملصق من تصميم المستخدم — نفس ضمانات الطباعة الحرارية (أبيض/أسود، باركود من غير تصغير CSS) */
  renderLayoutLabel(item, layout, options = {}) {
    const { returnString = false, type = 'device' } = options;
    const showPrice = options.showPrice !== undefined ? Boolean(options.showPrice) : true;
    const showShopName = options.showShopName !== false;
    const prof = this.labelLayoutProfile(layout);
    const W = prof.labelWidthPx, H = prof.labelHeightPx;
    const s = Math.min(layout.w / 38, layout.h / 25);   // تكبير الخطوط مع المقاس
    const pad = Math.max(2, Math.round(2 * s));
    const code = this.getPrintableCode(item, { type });
    const ctx = { showPrice, showShopName, code };
    const arabicDigits = !!(window.ElosPrintDigits && window.ElosPrintDigits.arabicMode && window.ElosPrintDigits.arabicMode());

    const label = document.createElement('div');
    label.className = 'barcode-label barcode-label-single barcode-label-thermal-safe barcode-label-custom';
    label.style.cssText = `width:${W}px;height:${H}px;max-width:${W}px;max-height:${H}px;background:#ffffff;` +
      'box-sizing:border-box;overflow:hidden;color:#000000;font-family:Arial,sans-serif;';
    // الطباعة بتصفّر padding/justify على .barcode-label — فالتخطيط في غلاف جوّه
    const inner = document.createElement('div');
    inner.style.cssText = `width:${W}px;height:${H}px;padding:${pad}px;box-sizing:border-box;display:flex;` +
      'flex-direction:column;justify-content:space-around;align-items:stretch;overflow:hidden;';
    label.appendChild(inner);

    const JUST = { start: 'flex-start', center: 'center', end: 'flex-end' };
    const availW = W - pad * 2;

    layout.rows.forEach(row => {
      const parts = [];
      row.cells.forEach(cell => {
        if (cell.el === 'barcode') {
          if (!code) return;
          const barH = Math.round(cell.h * s);
          const bp = { moduleWidthPx: Math.max(1.2, Math.round(1.2 * s * 10) / 10), barcodeHeightPx: barH,
                       marginPx: Math.round(4 * s), fontSize: 9, textMarginPx: 1, barcodeWidthPx: availW };
          let svg = this.renderBarcodeSVG(code, { profile: bp, showText: false });
          // الكود الطويل ممكن يطلع أعرض من الملصق → نقلّل الهامش الأول وبعدين نرفّع
          // الخطوط بالنسبة (مش تصغير CSS) لحد 1px بس — أرفع من كده السكانر الرخيص
          // مابيقراش، فبنعلّم الملصق (data-barcode-tight) والمصمّم بيحذّر.
          const widthOf = (x) => { const mm = /\swidth="([\d.]+)/.exec(x); return mm ? parseFloat(mm[1]) : 0; };
          let sw = widthOf(svg);
          if (sw > availW) {
            const bars = Math.max(1, sw - bp.marginPx * 2);
            bp.marginPx = 2;
            const want = bp.moduleWidthPx * (availW - 4) / bars;
            if (want < bp.moduleWidthPx) bp.moduleWidthPx = Math.max(1, Math.floor(want * 100) / 100);
            if (want < 1.2) label.setAttribute('data-barcode-tight', want < 1 ? 'overflow' : 'thin');
            svg = this.renderBarcodeSVG(code, { profile: bp, showText: false });
          }
          const d = document.createElement('div');
          d.setAttribute('data-el', 'barcode');
          d.style.cssText = 'display:flex;justify-content:center;flex-shrink:0;background:#ffffff;';
          d.innerHTML = svg;
          parts.push({ node: d, cell });
          return;
        }
        const text = this.labelElementText(cell.el, item, ctx);
        if (!text) return;
        const span = document.createElement('span');
        span.setAttribute('data-el', cell.el);
        let fs = cell.fs * s;
        if (cell.el === 'price' && arabicDigits) fs *= 1.25;   // نفس تعويض priceFontSize
        const wrap = cell.el === 'product' || cell.el === 'model';
        span.style.cssText = `font-size:${Math.round(fs * 10) / 10}px;font-weight:${cell.b ? 'bold' : 'normal'};line-height:1.2;` +
          `text-align:${cell.al === 'start' ? 'right' : cell.al === 'end' ? 'left' : 'center'};min-width:0;` +
          (wrap ? 'overflow-wrap:break-word;word-break:break-word;' : 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;') +
          (cell.el === 'code' || cell.el === 'price' || cell.el === 'extra' ? 'direction:ltr;unicode-bidi:isolate;' : 'direction:rtl;') +
          (cell.el === 'code' ? 'font-family:monospace;' : '') +
          (cell.el === 'price' && cell.box ? 'border:1px solid #000000;padding:0 3px;' : '');
        span.textContent = text;
        parts.push({ node: span, cell });
      });
      if (!parts.length) return;

      const r = document.createElement('div');
      r.setAttribute('data-row', '');
      const only = parts.length === 1 ? parts[0].cell : null;
      r.style.cssText = 'display:flex;align-items:center;gap:4px;width:100%;min-width:0;flex-shrink:0;' +
        `justify-content:${only ? (JUST[only.al] || 'center') : (parts.every(p => p.cell.al === 'center') ? 'center' : 'space-between')};` +
        (row.line ? 'border-bottom:1px solid #000000;padding-bottom:1px;' : '');
      // عنصر واحد بيمدّ عرض الصف عشان المحاذاة تبان (الباركود مستثنى — مقاسه ثابت).
      // في صف فيه أكتر من عنصر: السعر/الكود/البطارية مايتقصّوش أبداً، والنص الطويل
      // (اسم المحل/الموديل) هو اللي بيتقص — زي الملصق القديم.
      const FIXED = { price: 1, code: 1, extra: 1, ram: 1, battery: 1, cycles: 1, barcode: 1 };
      parts.forEach(p => {
        // 🔁 «البطارية / الرام» لما فيها دورات الشحن (أطول) بتبقى قابلة للقص (ellipsis)
        //    عشان ماتزقّش السعر/الكود برّه الملصق الصغير — من غير دورات زي ما هي بالظبط
        const shrinkExtra = p.cell.el === 'extra' && / C:\d/.test(p.node.textContent || '');
        if (only) { if (p.cell.el !== 'barcode') p.node.style.flex = '1'; }
        else p.node.style.flex = FIXED[p.cell.el] && !shrinkExtra ? '0 0 auto' : '1 1 auto';
        r.appendChild(p.node);
      });
      inner.appendChild(r);
    });

    window.ElosPrintDigits.node(label);
    return returnString ? label.outerHTML : label;
  },

  /** 🔁 دورات الشحن (M187) للملصق: رقم صحيح > 0 أو null (فاضي/0/مش رقم = مايتطبعش) */
  labelCycles(item) {
    const v = item ? (item.battery_cycles ?? item.cycles) : null;
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  },

  formatPrice(price) {
    const num = Number(price || 0);
    return num.toLocaleString('en-US') + ' ' + this.currencyLabel();
  },

  /**
   * 🔢 الأرقام العربي (٠-٩) أصغر بصرياً من اللاتيني بنفس الحجم، فالسعر بيتكبر ~25%
   * لما الإعداد شغّال. الإعداد مطفي = نفس الحجم بالظبط.
   */
  priceFontSize(profile) {
    const arabic = !!(window.ElosPrintDigits && window.ElosPrintDigits.arabicMode && window.ElosPrintDigits.arabicMode());
    return arabic ? Math.round(profile.priceSize * 1.25 * 10) / 10 : profile.priceSize;
  },

  /**
   * 💱 رمز العملة على الليبل — كان «L.E» ثابت مهما كانت العملة المختارة
   * (2026-09-21: العميل مختار ريال سعودي والباركود بيطبع بالجنيه). الليبل
   * بالإنجليزي فبنستخدم الكود الإنجليزي للعملة؛ الافتراضي «L.E» زي ما كان.
   */
  currencyLabel() {
    try {
      const sym = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').trim();
      if (!sym || sym === 'ج.م' || sym === 'EGP') return 'L.E';
      const EN = { 'ر.س': 'SAR', 'د.إ': 'AED', 'د.ك': 'KWD', '$': '$', '€': '€',
                   SAR: 'SAR', AED: 'AED', KWD: 'KWD', USD: '$', EUR: '€' };
      return EN[sym] || EN[sym.toUpperCase()] || sym;
    } catch (e) { return 'L.E'; }
  },

  /**
   * Create an error SVG placeholder.
   * @private
   */
  _createErrorSVG(message, width, height) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>
      <text x="${width/2}" y="${height/2}" text-anchor="middle" fill="#ff0000" font-size="10">${message}</text>
    </svg>`;
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 📏 BARCODE TYPE DETECTION
  // ═══════════════════════════════════════════════════════════════════════════════

  /**
   * Determine item type from barcode value.
   * @param {String} code - The barcode
   * @returns {String} 'device' | 'accessory' | 'repair' | 'unknown'
   */
  getBarcodeType(code) {
    if (!code) return 'unknown';
    const cleanCode = String(code).trim();

    // New devices: 5 digits (10000-19999)
    if (/^\d{5}$/.test(cleanCode)) {
      const numCode = parseInt(cleanCode, 10);
      if (numCode >= 10000 && numCode <= 19999) return 'device';
      if (numCode >= 50000 && numCode <= 89999) return 'accessory';
    }

    // Legacy devices: 4 digits (1000-4999)
    if (/^\d{4}$/.test(cleanCode)) {
      const numCode = parseInt(cleanCode, 10);
      if (numCode >= 1000 && numCode <= 4999) return 'device';
      if (numCode >= 5000 && numCode <= 8999) return 'accessory';
    }

    // Legacy accessories: 6 digits
    if (/^\d{6}$/.test(cleanCode)) {
      const numCode = parseInt(cleanCode, 10);
      if (numCode >= 100000 && numCode <= 999999) return 'accessory';
    }

    // EAN-13 prefix detection
    if (cleanCode.length === 13 && /^\d+$/.test(cleanCode)) {
      const prefix = cleanCode[0];
      if (prefix === '2') return 'device';
      if (prefix === '3') return 'accessory';
      if (prefix === '4') return 'repair';
    }

    return 'unknown';
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🖨️ PRINT FUNCTION (Main Entry Point for Printing)
  // ═══════════════════════════════════════════════════════════════════════════════

  /**
   * Print barcode labels.
   * This is the main printing function that both Inventory and POS should use.
   *
   * @param {Array|Object} items - Item(s) to print
   * @param {Object} options - { type, labelType, copies, showPrice, showShopName }
   */
  async printLabels(items, options = {}) {
    const itemsArray = Array.isArray(items) ? items : [items];
    const {
      type = 'device',
      labelType = 'single',
      copies = 1,
      showPrice = true,
      showShopName = true
    } = options;

    const labelProfile = labelType === 'split' ? 'SPLIT' : 'FULL';
    const profile = this.PRINTER_PROFILES[labelProfile];
    // CRITICAL: page size is always the FULL variant — الاستيكر الفعلي مقاس كامل
    // حتى لو بنطبع نصين (split) عليه. 🏷️ ملصقات الصيانة بتتبع إعداد المقاس (38×25 أو 60×40).
    const pageProfileName = this.resolveProfileName('FULL', type);
    let pageProfile = this.PRINTER_PROFILES[pageProfileName] || this.PRINTER_PROFILES.FULL;
    // 🎨 الملصق العادي من تصميم المستخدم → الصفحة بمقاس التصميم (40×30، 50×30…)
    if (labelProfile === 'FULL' && type !== 'repair') {
      const layout = this.getLabelLayout();
      if (layout) pageProfile = this.labelLayoutProfile(layout);
    }

    // Generate all label HTML
    Logger.log('[BARCODE] printLabels - showPrice:', showPrice, 'labelProfile:', labelProfile, 'type:', type);
    let allLabelsHTML = '';
    // 🔢 `copies` = عدد **الباركودات** (قطعة = باركود) مش عدد الاستيكرات. الملصق
    //    المقسوم فيه باركودين، فكان 10 نسخ بتطلع 20 باركود (10 استيكر × 2) والمستخدم
    //    عنده 10 قطع بس (2026-09-21). دلوقتي بنرصّ القطع اتنين اتنين على الاستيكر:
    //    10 قطع = 5 استيكرات، و11 قطعة = 6 استيكرات آخرها نصه التاني فاضي (أو الصنف
    //    اللي بعده لو فيه أكتر من صنف — النصين بيتقصّوا من بعض على أي حال).
    const pieces = [];
    itemsArray.forEach(item => { for (let i = 0; i < copies; i++) pieces.push(item); });
    const renderOpts = { labelProfile, showPrice, showShopName, type, returnString: true };
    const isSplitProfile = String(this.resolveProfileName(labelProfile, type)).indexOf('SPLIT') === 0;
    if (isSplitProfile) {
      for (let i = 0; i < pieces.length; i += 2) {
        allLabelsHTML += this.renderLabelHTML(pieces[i], { ...renderOpts, secondItem: (i + 1 < pieces.length) ? pieces[i + 1] : null });
      }
    } else {
      pieces.forEach(item => { allLabelsHTML += this.renderLabelHTML(item, renderOpts); });
    }

    // Build print HTML with thermal-safe CSS (always use FULL page size)
    const printHTML = this._buildPrintHTML(allLabelsHTML, { profile: pageProfile, labelType, showPrice });

    // ✅ قراءة إعدادات طابعة الباركود
    const _barcodeSettings = JSON.parse(localStorage.getItem('appSettings') || '{}');
    const _barcodeSilent = _barcodeSettings.barcodePrinterSilentMode || false;
    const _barcodeDeviceName = _barcodeSettings.barcodePrinterDeviceName || '';

    // Try silent print first (Electron printBridge)
    let printBridge = null;
    if (typeof window !== 'undefined' && window.printBridge && typeof window.printBridge.printSilent === 'function') {
      printBridge = window.printBridge;
    } else if (typeof window !== 'undefined' && window.parent && window.parent.printBridge) {
      printBridge = window.parent.printBridge;
    } else if (typeof window !== 'undefined' && window.opener && window.opener.printBridge) {
      printBridge = window.opener.printBridge;
    }

    if (_barcodeSilent && printBridge) {
      try {
        // ✅ حساب pageSize بالميكرون حسب نوع اللابل
        const pageSizeW = pageProfile.labelWidthMM * 1000; // mm to microns
        const pageSizeH = pageProfile.labelHeightMM * 1000;

        Logger.log('[PRINT] 🏷️ Silent barcode print to:', _barcodeDeviceName || 'default', 'size:', pageProfile.labelWidthMM + 'x' + pageProfile.labelHeightMM + 'mm');
        printBridge.printSilent({
          htmlContent: printHTML,
          deviceName: _barcodeDeviceName || undefined,
          pageSize: { width: pageSizeW, height: pageSizeH }
        });
        Logger.log('[PRINT] ✅ Barcode silent print sent');
        if (typeof showToast === 'function') showToast('🏷️ تم إرسال الباركود للطابعة', 'success');
        return;
      } catch (error) {
        Logger.error('[PRINT] Barcode silent print failed:', error);
      }
    }

    // Fallback: Open print preview window (always use FULL page size)
    this._openPrintWindow(printHTML, { profile: pageProfile, labelType, showPrice });
  },

  /**
   * Build the complete print HTML document.
   * @private
   */
  _buildPrintHTML(labelsHTML, options) {
    const { profile, labelType, showPrice } = options;

    return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Print Barcode - XPrinter 233B</title>
        <style>
          /* ═══════════════════════════════════════════════════════════════
             THERMAL-SAFE PRINT STYLES
             These styles ensure reliable barcode printing on thermal printers.
             ═══════════════════════════════════════════════════════════════ */

          * { margin: 0; padding: 0; box-sizing: border-box; }

          body {
            font-family: Arial, sans-serif;
            background: white;
            padding: 0;
            margin: 0;
          }

          .preview {
            display: block;
            margin: 0;
            padding: 0;
          }

          /* ═══════════════════════════════════════════════════════════════
             CRITICAL: Barcode label thermal-safe rules
             ═══════════════════════════════════════════════════════════════ */
          .barcode-label {
            border: none !important;
            box-shadow: none !important;
            border-radius: 0 !important;
            margin: 0 !important;
            padding: 0 !important;
            page-break-after: always;
            page-break-inside: avoid;
            background: #ffffff !important;
            /* CRITICAL: Start from top-left, no centering */
            display: flex !important;
            flex-direction: column !important;
            justify-content: flex-start !important;
            align-items: center !important;
          }

          /* Force black text on white background */
          .barcode-label * {
            color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }

          /* ═══════════════════════════════════════════════════════════════
             CRITICAL: SVG barcode rendering - NO SCALING
             ═══════════════════════════════════════════════════════════════ */
          .barcode-label svg {
            display: block !important;
            visibility: visible !important;
            /* NO max-width: 100% - this would scale the barcode! */
            /* NO transform: scale() - exact pixels only! */
          }

          /* Ensure SVG bars are black and visible */
          .barcode-label svg rect {
            fill-opacity: 1 !important;
          }

          /* Ensure SVG text is black */
          .barcode-label svg text {
            fill: #000000 !important;
          }

          @page {
            size: ${profile.labelWidthMM}mm ${profile.labelHeightMM}mm;
            margin: 0;
          }
        </style>
      </head>
      <body>
        <div class="preview">${labelsHTML}</div>
      </body>
      </html>
    `;
  },

  /**
   * Open a print preview window with controls.
   * @private
   */
  _openPrintWindow(printHTML, options) {
    const { profile, labelType, showPrice } = options;

    const printWindow = window.open('', '_blank', 'width=700,height=500');

    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Print Barcode - XPrinter 233B</title>
        <style>
          * { margin: 0; padding: 0; box-sizing: border-box; }
          body { font-family: Arial, sans-serif; background: #f0f0f0; padding: 20px; }
          .controls {
            position: fixed; top: 10px; right: 10px;
            display: flex; gap: 10px; background: white;
            padding: 15px; border-radius: 10px;
            box-shadow: 0 4px 15px rgba(0,0,0,0.2); z-index: 1000;
          }
          .controls button {
            padding: 12px 25px; border: none; border-radius: 8px;
            font-size: 14px; font-weight: bold; cursor: pointer;
          }
          .btn-print { background: #3b82f6; color: white; }
          .btn-print:hover { background: #2563eb; }
          .btn-close { background: #666; color: white; }
          .btn-close:hover { background: #555; }
          .preview {
            display: flex; flex-wrap: wrap; gap: 20px;
            justify-content: center; margin-top: 70px;
          }
          .barcode-label {
            border: 1px dashed #999;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
          }
          .info {
            position: fixed; bottom: 10px; left: 50%;
            transform: translateX(-50%); background: #333;
            color: white; padding: 10px 20px; border-radius: 8px; font-size: 13px;
          }

          @media print {
            .controls, .info { display: none !important; }
            body { background: white; padding: 0; margin: 0; }
            .preview { display: block; margin: 0; padding: 0; }
            .barcode-label {
              border: none !important;
              box-shadow: none !important;
              border-radius: 0 !important;
              margin: 0 !important;
              padding: 0 !important;
              page-break-after: always;
              page-break-inside: avoid;
              background: #ffffff !important;
              display: flex !important;
              flex-direction: column !important;
              justify-content: flex-start !important;
              align-items: center !important;
            }
            .barcode-label * {
              color: #000000 !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            .barcode-label svg {
              display: block !important;
              visibility: visible !important;
            }
            .barcode-label svg rect {
              fill-opacity: 1 !important;
            }
            .barcode-label svg text {
              fill: #000000 !important;
            }
            @page { size: ${profile.labelWidthMM}mm ${profile.labelHeightMM}mm; margin: 0; }
          }
        </style>
      </head>
      <body>
        <div class="controls">
          <button class="btn-print" onclick="window.print()">🖨️ Print</button>
          <button class="btn-close" onclick="window.close()">✕ Close</button>
        </div>
        <div class="info">
          XPrinter 233B | ${profile.labelWidthMM}×${profile.labelHeightMM}mm | ${labelType === 'split' ? 'Split (2x)' : 'Full'} | ${showPrice ? 'With Price' : 'No Price'}
        </div>
        <div class="preview">${printHTML.replace(/<html>[\s\S]*<body>/, '').replace(/<\/body>[\s\S]*<\/html>/, '')}</div>
      </body>
      </html>
    `);

    printWindow.document.close();
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🔍 QA DIAGNOSTICS
  // ═══════════════════════════════════════════════════════════════════════════════

  /**
   * Get diagnostic info for a barcode.
   * Used by the preview debug overlay.
   *
   * @param {String} code - The barcode
   * @param {String} labelProfile - 'FULL' or 'SPLIT'
   * @returns {Object} Diagnostic information
   */
  getDiagnostics(code, labelProfile = 'FULL') {
    const decision = this.decideFormat(code);
    const profile = this.PRINTER_PROFILES[labelProfile] || this.PRINTER_PROFILES.FULL;

    return {
      version: this.VERSION,
      inputCode: code,
      normalizedCode: decision.normalizedCode,
      format: decision.format,
      isValid: decision.isValid,
      notes: decision.notes,
      profile: {
        name: profile.name,
        labelSize: `${profile.labelWidthMM}×${profile.labelHeightMM}mm`,
        labelPx: `${profile.labelWidthPx}×${profile.labelHeightPx}px`,
        barcodePx: `${profile.barcodeWidthPx}×${profile.barcodeHeightPx}px`,
        moduleWidthPx: profile.moduleWidthPx,
        marginPx: profile.marginPx,
        fontSize: profile.fontSize
      },
      thermal: {
        moduleWidthOk: profile.moduleWidthPx >= 2.4,
        quietZoneOk: profile.marginPx >= 10,
        heightOk: profile.barcodeHeightPx >= 20,
        recommendation: this._getThermalRecommendation(profile)
      }
    };
  },

  /**
   * Get thermal printing recommendation.
   * @private
   */
  _getThermalRecommendation(profile) {
    const issues = [];

    if (profile.moduleWidthPx < 2.4) {
      issues.push(`Module width ${profile.moduleWidthPx}px < 2.4px minimum`);
    }
    if (profile.marginPx < 10) {
      issues.push(`Quiet zone ${profile.marginPx}px < 10px minimum`);
    }
    if (profile.barcodeHeightPx < 20) {
      issues.push(`Bar height ${profile.barcodeHeightPx}px < 20px minimum`);
    }

    if (issues.length === 0) {
      return '✅ All thermal requirements met';
    }

    return '⚠️ Issues: ' + issues.join('; ');
  },

  /**
   * Create a debug overlay element for the preview.
   * Shows diagnostic info without printing it.
   *
   * @param {String} code - The barcode
   * @param {String} labelProfile - 'FULL' or 'SPLIT'
   * @returns {HTMLElement} Debug overlay element
   */
  createDebugOverlay(code, labelProfile = 'FULL') {
    const diag = this.getDiagnostics(code, labelProfile);

    const overlay = document.createElement('div');
    overlay.className = 'barcode-debug-overlay no-print';
    overlay.style.cssText = `
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      background: rgba(0, 0, 0, 0.85);
      color: #00ff00;
      font-family: monospace;
      font-size: 9px;
      padding: 4px;
      display: none;
      z-index: 100;
      white-space: pre-wrap;
    `;

    overlay.innerHTML = `
<strong>BarcodeService v${diag.version}</strong>
Format: ${diag.format} | Code: ${diag.normalizedCode}
Module: ${diag.profile.moduleWidthPx}px | Margin: ${diag.profile.marginPx}px
Size: ${diag.profile.barcodePx}
${diag.thermal.recommendation}
${diag.notes.join('\n')}
    `.trim();

    return overlay;
  },

  // ═══════════════════════════════════════════════════════════════════════════════
  // 🔄 LEGACY COMPATIBILITY LAYER
  // ═══════════════════════════════════════════════════════════════════════════════
  // These methods maintain backward compatibility with existing code that
  // calls the old API patterns.

  /**
   * Legacy: Generate barcode SVG (delegates to renderBarcodeSVG)
   */
  generateCode128SVG(text, width, height) {
    return this.renderBarcodeSVG(text, { labelProfile: 'FULL' });
  },

  /**
   * Legacy: Print barcodes (delegates to printLabels)
   */
  printBarcodes(items, options = {}) {
    return this.printLabels(items, options);
  },

  /**
   * Legacy: Generate label (delegates to renderLabelHTML)
   */
  generateLabel(item, type, options = {}) {
    const labelProfile = options.labelType === 'split' ? 'SPLIT' : 'FULL';
    return this.renderLabelHTML(item, { ...options, labelProfile, type });
  },

  /**
   * Legacy: Extract short barcode
   */
  extractShortBarcode(item, maxLength = 6) {
    return this.getPrintableCode(item, { preferShort: true });
  },

  /**
   * Legacy: Extract barcode
   */
  extractBarcode(item) {
    return this.getPrintableCode(item, { preferShort: false });
  }
};

// ═══════════════════════════════════════════════════════════════════════════════
// 🌐 GLOBAL EXPORT
// ═══════════════════════════════════════════════════════════════════════════════
window.BarcodeService = BarcodeService;

// Log initialization
Logger.log(`[BARCODE] BarcodeService v${BarcodeService.VERSION} initialized`);
Logger.log('[BARCODE] Thermal-safe profiles:', Object.keys(BarcodeService.PRINTER_PROFILES).join(', '));

