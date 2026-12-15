# ELOS 4.2.0 — Original Visual Design System

**Extraction method:** read-only inspection of the original renderer source at `D:\elos-full\renderer`, cross-checked against genuine screenshots of the running installed application (`C:\Program Files\ELOS\ELOS Accounting\ELOS Accounting.exe`, Electron 33.4.11 / Chrome 130). No values below are invented.

**Primary source files**
`styles/tokens.css` (v3.0 theme tokens), `styles/tokens-alias.css` (legacy aliases), `styles/variables.css` (v2.0 sizing scale), `styles/base.css`, `styles/layout.css`, `styles/components.css`, `styles/responsive.css`, `styles/font-sizes.css`, `styles/themes/dark.css`, `styles/themes/light.css`, `app.html` (shell layout overrides), `icons/lucide.min.js`, `libs/chart.min.js`.

---

## 1. Color system

### Dark theme — default in this capture session (`:root` in `tokens.css`)
| Role | Token | Value |
|---|---|---|
| App background | `--ds-bg` | `#0a0e14` |
| Secondary surface | `--ds-bg-secondary` | `#151921` |
| Tertiary surface | `--ds-bg-tertiary` | `#1a1f29` |
| Card surface | `--ds-bg-card` | `#1e2530` |
| Hover surface | `--ds-bg-hover` | `#252b38` |
| Elevated surface | `--ds-bg-elevated` | `#1f2533` |
| Primary text | `--ds-text` | `#f1f5f9` |
| Secondary text | `--ds-text-secondary` | `#94a3b8` |
| Muted text | `--ds-text-muted` | `#64748b` |
| Border | `--ds-border` | `#1e2530` |
| Border light | `--ds-border-light` | `#2a3441` |
| Focus border | `--ds-border-focus` | `#00BCD4` |
| Brand (ELOS cyan, from logo) | `--ds-brand` | `#00BCD4` |
| Brand hover / active | `--ds-brand-hover` / `--ds-brand-active` | `#0097A7` / `#00838F` |
| Brand tint | `--ds-brand-light` | `rgba(0,188,212,0.15)` |
| Secondary accent (ELOS orange) | `--ds-accent-orange` | `#F4511E` |
| Success | `--ds-success` | `#10b981` |
| Warning / danger / info | `--ds-warning` / `--ds-danger` / `--ds-info` | defined in `tokens.css` (semantic triplet, each with hover/bg/light/glow variants) |

### Light theme (`[data-theme="light"]`)
`--ds-bg: #f5f7fa` · `--ds-bg-card: #ffffff` · `--ds-text: #111827` · `--ds-border: #d1d5db` · `--ds-brand: #2563eb`.
Evidence: `07-WORKFLOWS/04-theme-switch-sequence/02-light-theme.png` and `11-RESPONSIVE-STATES/*`.

Legacy names (`--bg`, `--card`, `--text-primary`, `--accent`, `--line`, …) are aliases defined in `tokens-alias.css`; implementers should prefer the `--ds-*` tokens.

---

## 2. Dimensions and layout

| Element | Value | Source |
|---|---|---|
| Sidebar width | `260px` (compressed to `220px` at a narrow breakpoint) | `app.html:56`, `app.html:1232` |
| App topbar height | `60px` | `app.html:57` |
| Generic page header height | `72px` | `variables.css --header-height` |
| Bottom dock / horizontal navigation | fixed dock with active pill, icon + Arabic label | `app.html:675`, screenshots |
| Content padding | `24px` (`--space-lg`) | `layout.css .page-content` |
| Input height | `52px` | `variables.css` |
| Button heights | `48px` default, `40px` small, `56px` large | `variables.css` |
| Icon sizes | `14 / 18 / 24 / 32 / 48px` | `variables.css` |
| Modal width | `90%`, `max-width: 600px`, `max-height: 90vh` | `components.css:681` |
| Modal variants | `sm 400px` · `lg 800px` · `xl 1000px` · `full 95% / 95vh` | `components.css:754-757` |
| Z-index scale | dropdown 100, sticky 200, fixed 300, modal backdrop 400, modal 500, popover 600, tooltip 700, toast 800 | `variables.css` |

Capture viewport: `1920×1080` physical, maximized window viewport `1920×1032`, DPR 1, zoom 100%.

---

## 3. Typography

- **Font stack (shell):** `"Tajawal", "Cairo", "Segoe UI", system-ui, sans-serif` (`app.html`).
- **Font stack (base stylesheet):** `'Segoe UI', 'Cairo', 'Tajawal', system-ui` (`base.css`).
- **Tajawal** weights 400/500/700/800/900 are loaded from Google Fonts in `app.html` — an external dependency, not a bundled font file. No local `.woff/.ttf` was found in the renderer tree.
- **Scale:** `xs 14px`, `sm 14px`, `base 16px`, `lg 20px`, `xl 26px`, `2xl 34px`, `3xl 48px`; body text guarded by `font-size: max(16px, var(--text-base))`.
- **Weights:** 400 normal, 500 medium, 600 semibold, 700 bold, 900 black.
- **Line heights:** 1, 1.25, 1.375, 1.5, 1.625. Letter spacing: `-0.025em / 0 / 0.025em`.
- KPI numbers are large and bold; secondary comparison text (`أمس`) is small and muted — visible in `01-DASHBOARD/02-dashboard-main.png`.

---

## 4. Spacing, radii, shadows, motion

- **Spacing:** `xs 6px`, `sm 10px`, `md 16px`, `lg 24px`, `xl 32px`, `2xl 48px`.
- **Radii:** `sm 8px`, `md 12px`, `lg 16px`, `xl 20px`, `full 9999px`. Cards use large radii; modals use `20px`.
- **Shadows:** `sm 0 2px 4px rgba(0,0,0,.1)` · `md 0 4px 12px rgba(0,0,0,.15)` · `lg 0 8px 24px rgba(0,0,0,.2)` · `xl 0 12px 32px rgba(0,0,0,.25)`, plus theme-specific glow variants.
- **Transitions:** fast `150ms`, normal `250ms`, slow `400ms`, all `ease`. Buttons lift `translateY(-2px)` on hover.
- Scrollbars: 8px, thin, thumb `var(--scrollbar-thumb)` with `10px` radius (`app.html`).

---

## 5. Components

- **Buttons:** `.btn` height 48px, 24px horizontal padding, radius 12px, semibold, gap 10px, hover lift. Variants: `primary` (brand cyan/blue + white, shadow-md, glow on hover), `secondary`, `success`, `danger`, `warning`, `info`.
- **Inputs:** `.input` / `.form-control`, 52px height, focus uses `--ds-border-focus`; placeholders muted. Form labels sit above fields; required fields marked with `*`.
- **Tables:** `.table` with sticky/tinted header (`th`), row hover highlight, last-row border suppression, utility alignment classes `.text-left/.text-center`.
- **Cards:** `.card` with surface background, border, radius, and hover lift. KPI cards are wide with large numbers and comparison lines.
- **Modals:** full-screen overlay with `var(--overlay-bg)`, centered panel, scale+fade transition, header/body/footer structure, close button at top-left in RTL.
- **Navigation:** `.nav-item` with active state (`app.html:264`), icon + text, nested dropdown groups; bottom dock for primary routes.
- **Toast / skeleton / onboarding tips** are implemented in `spa/toast.js`, `spa/skeleton.js`, `spa/onboarding-tips.js`.

---

## 6. Icons, charts, RTL and responsive behavior

- **Icons:** Lucide, bundled at `renderer/icons/lucide.min.js` and initialized by `js/lucide-init.js`; used via `data-lucide` attributes and via `<i>` / inline SVG. Original bundle copied to `12-ASSETS/icons/lucide.min.js`. Some screens use emoji as route icons (`spa/app.js`).
- **Charts:** Chart.js at `renderer/libs/chart.min.js`. Other bundled libraries: `xlsx.full.min.js`, `jspdf.min.js`, `html2canvas.min.js`, `html2pdf.min.js`, `jsbarcode.min.js`.
- **Direction:** shell is `<html lang="ar" dir="rtl">`; logical properties and RTL ordering are used throughout. Dates/numbers use Arabic-EG locale with Latin digits (`ar-EG-u-nu-latn`) in print views. Amounts use `ج.م`. Some numeric cells are deliberately `direction: ltr`.
- **Breakpoints observed in stylesheets:** `max-width` 560, 600, 760, 767, 768, 900, 991, 992, 1000, 1100, 1199, 1200, 1366, 1400px; `min-width` 1200, 1500, 1600px; height-based 550–700px; `prefers-reduced-motion`; `@media print`.
- **Evidence:** `11-RESPONSIVE-STATES/` contains genuine renders at `1280×800`, `1024×768`, `768×1024`, `390×844` for home, POS, reports and settings. Below ~768px the sidebar collapses into the bottom dock and KPI cards reflow to a single column.

---

## 7. Caveats

- Some legacy screens carry their own inline `<style>` blocks that override the shared tokens; the per-screen metadata JSONs record what was actually observed on each screen.
- Theme is persisted by `theme-sync.js`; captures in this library are predominantly dark theme, with a documented light-theme sequence in `07-WORKFLOWS`.
- This document describes the **original** UI for reconstruction. It is not a redesign specification.
