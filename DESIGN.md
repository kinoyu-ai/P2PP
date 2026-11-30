---
name: P2PS
description: Archival Print Folio design system for a real-time browser paint studio and PostScript (.ps / .eps) code generator.
colors:
  copper-500: "#a34d20"
  copper-600: "#8c3d16"
  copper-200: "#ddb59b"
  copper-100: "#f4e6db"
  steel-600: "#335c81"
  steel-700: "#21486b"
  steel-100: "#e6eef4"
  success-600: "#1f6344"
  danger-500: "#c43b31"
  danger-100: "#fce8e6"
  slate-900: "#1b2a3d"
  slate-800: "#22344a"
  slate-700: "#2e4560"
  slate-600: "#415b7a"
  slate-text: "#f6f3ec"
  slate-muted: "#c6d7ea"
  plate-white: "#ffffff"
  stone-50: "#faf8f3"
  stone-100: "#f3efe6"
  stone-150: "#e8e2d5"
  stone-200: "#dbd4c6"
  stone-300: "#c9c1b2"
  ink-900: "#182330"
  ink-700: "#334254"
  ink-600: "#4d5b6c"
typography:
  headline:
    fontFamily: "\"BIZ UDPGothic\", \"Hiragino Kaku Gothic ProN\", \"Yu Gothic UI\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1.15rem"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0.08em"
  title:
    fontFamily: "\"BIZ UDPGothic\", \"Hiragino Kaku Gothic ProN\", \"Yu Gothic UI\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "0.9rem"
    fontWeight: 700
    lineHeight: 1.45
    letterSpacing: "0.02em"
  body:
    fontFamily: "\"BIZ UDPGothic\", \"Hiragino Kaku Gothic ProN\", \"Yu Gothic UI\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  label:
    fontFamily: "\"BIZ UDPGothic\", \"Hiragino Kaku Gothic ProN\", \"Yu Gothic UI\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "0.8rem"
    fontWeight: 500
    lineHeight: 1.45
    letterSpacing: "0em"
  code:
    fontFamily: "\"JetBrains Mono\", \"Cascadia Mono\", \"SFMono-Regular\", Consolas, \"Courier New\", monospace"
    fontSize: "0.79rem"
    fontWeight: 400
    lineHeight: 1.62
    letterSpacing: "0em"
    fontFeature: "\"tnum\" 1"
  mono-metric:
    fontFamily: "\"JetBrains Mono\", \"Cascadia Mono\", \"SFMono-Regular\", Consolas, \"Courier New\", monospace"
    fontSize: "0.78rem"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0em"
    fontFeature: "\"tnum\" 1"
rounded:
  none: "0px"
  xs: "3px"
  sm: "4px"
  pill: "10px"
  full: "50%"
spacing:
  xs: "4px"
  sm: "6px"
  md: "8px"
  base: "10px"
  lg: "14px"
  xl: "16px"
components:
  button-primary:
    backgroundColor: "{colors.copper-500}"
    textColor: "{colors.plate-white}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 11px"
  button-primary-hover:
    backgroundColor: "{colors.copper-600}"
    textColor: "{colors.plate-white}"
  button-chrome:
    backgroundColor: "{colors.slate-800}"
    textColor: "{colors.slate-text}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 11px"
  button-chrome-hover:
    backgroundColor: "{colors.slate-700}"
    textColor: "{colors.slate-text}"
  button-danger-armed:
    backgroundColor: "{colors.danger-500}"
    textColor: "{colors.plate-white}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 11px"
  tool-tile:
    backgroundColor: "transparent"
    textColor: "{colors.slate-muted}"
    rounded: "{rounded.sm}"
    width: "58px"
    height: "50px"
  tool-tile-active:
    backgroundColor: "{colors.copper-500}"
    textColor: "{colors.plate-white}"
    rounded: "{rounded.sm}"
    width: "58px"
    height: "50px"
  toggle-chip:
    backgroundColor: "{colors.plate-white}"
    textColor: "{colors.ink-700}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: "28px"
    padding: "0 9px"
  toggle-chip-active:
    backgroundColor: "{colors.steel-100}"
    textColor: "{colors.steel-700}"
  segmented-option:
    backgroundColor: "{colors.plate-white}"
    textColor: "{colors.ink-700}"
    typography: "{typography.mono-metric}"
    padding: "4px 9px"
  segmented-option-active:
    backgroundColor: "{colors.slate-900}"
    textColor: "{colors.plate-white}"
  segmented-option-steel-active:
    backgroundColor: "{colors.steel-600}"
    textColor: "{colors.plate-white}"
  ledger-chip:
    backgroundColor: "{colors.plate-white}"
    textColor: "{colors.ink-900}"
    typography: "{typography.mono-metric}"
    rounded: "{rounded.xs}"
    height: "26px"
    padding: "0 8px"
  ledger-chip-hovered:
    backgroundColor: "{colors.copper-100}"
    textColor: "{colors.ink-900}"
  ledger-chip-selected:
    backgroundColor: "{colors.copper-500}"
    textColor: "{colors.plate-white}"
  code-block:
    backgroundColor: "transparent"
    textColor: "{colors.ink-900}"
    typography: "{typography.code}"
    padding: "6px 16px"
  code-block-selected:
    backgroundColor: "{colors.copper-100}"
    textColor: "{colors.ink-900}"
  select-chrome:
    backgroundColor: "{colors.slate-800}"
    textColor: "{colors.slate-text}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 10px"
  select-workbench:
    backgroundColor: "{colors.plate-white}"
    textColor: "{colors.ink-900}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: "28px"
    padding: "0 8px"
  toast:
    backgroundColor: "{colors.slate-900}"
    textColor: "{colors.slate-text}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "6px 14px"
---

# Design System: P2PS

## Overview

**Creative North Star: "Archival Print Folio"**

P2PS treats browser-based drawing and real-time PostScript generation as a single physical craft table modeled on intaglio printmaking plates and archival specimen sheets. Deep Prussian slate command chrome frames the outer perimeter of the viewport, enclosing a warm archival stone drafting bed that holds a pure cotton-white drawing plate beside a pale cream-folio PostScript listing. Every stroke committed to the plate is indexed as a numbered catalog entry (`#01`, `#02`, …) synced 1:1 with live syntax-tinted PostScript path blocks and bi-directional copperplate cross-highlighting.

The visual system is calibrated for high-density, zero-scroll Operate-mode work without falling into either a dark-charcoal IDE/Figma clone or a bare pastel paint applet. High-contrast plane shifts separate drafting chrome from paper surfaces, crisp hairline edges define the print plate and rulers, and warm copperplate umber directs attention strictly to active tools, the bottom-left `(0, 0) pt` PostScript origin, primary `.ps` export, and focused path blocks. Built to execute statically with zero build steps or external network calls, the system relies on local-first Japanese and Latin workhorse fonts and self-contained inline vector iconography.

**Key Characteristics:**
- Dark Prussian slate perimeter chrome framing a bright warm-stone drafting workbench and pure cotton-white drawing plate.
- Exclusive Copperplate Umber focus voice paired with cool Archival Steel for PostScript operators, technical toggles, and geometry overlays.
- 1:1 synchronized plate ledger (`#01`–`#N`), interactive PostScript blocks, and canvas anchor/halo overlays.
- Zero-dependency local Japanese + Latin UI sans and tabular-numeral monospace for jitter-free PostScript coordinate readouts.
- Crisp architectural `0px` plate/proof geometry contrasted with utilitarian `4px` interactive controls and a single physical drop shadow lifting the drawing plate.

## Colors

A disciplined split-temperature archival palette pairing cool deep Prussian slate chrome with warm unbleached stone papers, accented sparingly by Copperplate Umber for human focus and Archival Steel for PostScript technical syntax.

### Primary
- **Copperplate Umber** (`copper-500`): Primary active voice used on the `.ps` download button, active tool rail tile, top command bar bottom seam, focus-visible outlines, input carets, active ink swatch outer ring, bottom-left `(0, 0) pt` origin crosshair and tag, selected plate ledger chips, selected PostScript code borders, and mobile active tab indicators. Darkened in implementation from the initial brief's `#b85c2b` to maintain WCAG AA contrast under white labels.
- **Deep Copperplate** (`copper-600`): Hover fill for the primary `.ps` export button and selected ledger chip delete action, and syntax ink for PostScript color operators (`setrgbcolor` / `setgray`).
- **Copperplate Rule** (`copper-200`): Top and bottom hairline highlight borders for hovered PostScript code blocks.
- **Copperplate Wash** (`copper-100`): Warm tint fill behind hovered plate ledger chips and selected PostScript code blocks.

### Secondary
- **Archival Steel** (`steel-600`): Technical control accent for active `.ps`/`.eps` format switches, active shape-fill toggle, active toggle-chip borders, resting range slider `accent-color`, and canvas BoundingBox dashed frames and cubic Bézier control handles.
- **Deep Archival Steel** (`steel-700`): High-contrast text inside active toggle chips and syntax ink for PostScript path/graphics keywords (`moveto`, `curveto`, `stroke`, `fill`, `arc`, etc.).
- **Steel Wash** (`steel-100`): Background fill for active workbench/inspector toggle chips (`グリッド`, `BBox`, `注釈`) and in-progress live draft PostScript code blocks.

### Tertiary
- **Archival Pine Success** (`success-600`): Transient button confirmation state (`コピー済み`) after copying PostScript code to the clipboard.
- **Vermilion Danger** (`danger-500`): Armed second-click state of the isolated Clear button (`もう一度押して消去`) and hover icon color for individual ledger chip deletion.
- **Vermilion Wash** (`danger-100`): Hover background fill on resting ledger chip delete buttons.

### Neutral
- **Prussian Slate Deep** (`slate-900`): Top command bar, bottom status bar, resting fill-toggle surface, active curve-mode segmented button, floating status toast, mobile active tab background, and the `2px` structural seam separating the workbench from the inspector.
- **Prussian Slate Mid** (`slate-800`): Left vertical tool rail, resting dark header buttons and dropdown selects, and the mobile tab bar strip.
- **Prussian Slate Hover** (`slate-700`): Hover fill for header buttons, header selects, and inactive tool rail tiles; also used for the status bar top hairline and inactive mobile tab count badge.
- **Prussian Slate Rule** (`slate-600`): Borders on dark chrome buttons, selects, ink swatches, and custom color inputs; vertical header danger divider, tool rail dividers, and status bar separators.
- **Archival Ivory Text** (`slate-text`): Primary light foreground for wordmark, chrome labels, active status coordinates, and toast messages on Prussian slate surfaces.
- **Slate Ice Muted** (`slate-muted`): Secondary subtitle (`Paint to PostScript`), resting tool tile icons/labels, status bar annotations, and hover borders on dark chrome controls.
- **Cotton Plate White** (`plate-white`): Pure drawing plate surface, resting light workbench controls (segmented buttons, dropdowns, toggle chips, ledger chips), and high-contrast foreground text on copper, steel, and danger fills.
- **Folio Cream** (`stone-50`): Live PostScript code listing background and translucent empty-state onboarding card surface.
- **Drafting Vellum** (`stone-100`): Parameter strip, PostScript inspector header, top/left point ruler backgrounds, scrollbar track, and segmented button hover fill.
- **Archival Stone Bed** (`stone-150`): Central matte workbench surface framing the floating cotton-white drawing plate.
- **Stone Hairline Light** (`stone-200`): Secondary internal dividers inside ledger chips and around PostScript header/footer blocks.
- **Stone Hairline** (`stone-300`): Primary `1px` edge stroke around the drawing plate, point rulers, parameter strip, inspector header, ledger strip, empty-state card, and light controls.
- **Carbon Ink** (`ink-900`): Primary dark foreground on stone and white surfaces, including body text, tabular numeric readouts, PostScript coordinates/literals, and empty-state headings.
- **Slate Graphite** (`ink-700`): Parameter strip labels and resting text inside light workbench controls.
- **Muted Drafting Ink** (`ink-600`): Secondary descriptions, empty ledger guidance, resting delete icons, hover border on toggle chips, and PostScript `%` comment syntax ink.

*(Note: The 8 preset ink swatches in the left rail — Prussian navy, carbon black, copperplate umber, steel blue, pine green, vermilion red, ochre, and plum — are user canvas drawing inks rather than UI surface tokens.)*

### Named Rules
**The Copperplate Singularity Rule.** Copperplate Umber (`#a34d20`) is reserved exclusively for active tool selection, primary `.ps` export, focus rings, the bottom-left `(0, 0) pt` origin marker, and 1:1 stroke/code cross-highlighting; resting sliders, toggle chips, and format switches use Archival Steel so the primary focal voice never dilutes.

**The Plane-Contrast Rule.** Major studio zones separate through luminance and temperature shifts — dark Prussian slate chrome (`#1b2a3d` / `#22344a`) against warm stone (`#e8e2d5` / `#faf8f3`) and cotton plate white (`#ffffff`) — anchored by deliberate `2px` structural seams (`#a34d20` below the header and `#1b2a3d` left of the inspector) rather than faint gray-on-gray nesting.

## Typography

**Display Font:** None (Operate-mode studio; the top-bar `P2PS` wordmark uses the UI sans stack at `1.15rem` bold).
**Body Font:** BIZ UDPGothic (with Hiragino Kaku Gothic ProN, Yu Gothic UI, Segoe UI, system-ui, sans-serif fallback)
**Label/Mono Font:** JetBrains Mono (with Cascadia Mono, SFMono-Regular, Consolas, Courier New, monospace fallback)

**Character:** A utilitarian Japanese + Latin workhorse sans paired with crisp tabular monospace keeps bilingual UI labels clean at compact workbench sizes while locking PostScript coordinates, pt readouts, and operator listings into rigid vertical columns.

### Hierarchy
- **Headline** (`700`, `1.15rem` desktop / `1.02rem` mobile, `1` line-height, `0.08em` tracking): Application wordmark (`P2PS`) anchored in the top command bar.
- **Title** (`700`, `0.9rem`, `1.45` line-height, `0.02em` tracking): Section header for the right PostScript inspector (`PostScript 出力`) and empty-plate prompt title (`0.93rem`).
- **Body** (`400`, `14px`, `1.45` line-height): Default document typography and concise onboarding copy (empty-plate description steps to `0.82rem` with a `38ch` max measure).
- **Label** (`500` resting / `600` active & field labels, `0.8rem`, `1.45` line-height): Command bar buttons, selects, and parameter strip controls; dense rail captions (`ペン`, `線色`, `塗り`), ledger badges, and bottom status bar metadata step down to `11.5px` (`11px` on narrow viewports).
- **Code** (`400` base / `600` keywords, DSC headers, and color operators, `0.79rem`, `1.62` line-height, tabular numerals): Interactive live PostScript listing inside `<pre>` with `white-space: pre`.
- **Mono Metric** (`600` / `500` in chips & segments, `0.78rem`, `1.45` line-height, tabular numerals): Live parameter readouts (`2.5 pt`), segmented PostScript operators (`curveto`, `lineto`, `.ps`, `.eps`), numbered ledger entries (`#01`, `11.5px`), status bar coordinates/stats (`11.5px`), and canvas origin tag (`+ (0, 0) pt`, `11px`).

### Named Rules
**The Tabular Coordinate Rule.** Every live coordinate, point value, plate index, status counter, and PostScript source line enforces `font-variant-numeric: tabular-nums` in the monospace stack so numbers never jitter horizontally during pointer movement.

**The Offline Foundry Rule.** Type stacks use local-first Japanese and Latin workhorse fonts with system fallbacks and zero external font CDN calls, guaranteeing immediate offline startup under static hosting.

## Layout

P2PS runs as a full-bleed `100dvh` (`overflow: hidden`) application grid with zero outer page scroll, keeping drawing plate and live PostScript listing simultaneously visible on desktop (`>= 960px`):

- **Desktop Grid (`>= 960px`):** `grid-template-rows: 52px minmax(0, 1fr) 30px` and `grid-template-columns: 76px minmax(0, 1fr) minmax(360px, 430px)`.
  - **Top Command Bar (`52px`):** Full-width 3-slot grid (`auto minmax(0, 1fr) auto`, `16px` horizontal padding, `14px` gap) grouping brand lockup, paper/sample selectors, and action toolbars with an isolated danger slot (`10px` left padding + `1px` divider).
  - **Left Tool Rail (`76px`):** Vertical centered flex column (`12px 8px` padding, `11px` gap) divided by `44px × 1px` rules into 5 drawing tools, 2×4 archival ink swatch grid + custom stroke picker, and shape fill toggle + fill picker.
  - **Central Workbench (`1fr`):** Stacked flex column with a `44px` min-height wrapping parameter strip (`6px 16px` padding, `10px 14px` gap, right-aligned toggle chips via `margin-left: auto`) above a flex-centered plate stage (`16px` padding). Inside the stage, `.plate-frame` forms a `26px 1fr` × `26px 1fr` CSS grid holding the `pt` unit corner, top horizontal ruler, left bottom-up PostScript Y ruler, and canvas. A `ResizeObserver` dynamically fits any paper preset (`640×480`, A4 landscape/portrait, `500×500 pt`) with scale clamped to `[0.25, 1.8]`.
  - **Right PostScript Inspector (`360px`–`430px`):** Stacked flex column with a `44px` min-height header (`6px 14px` padding), a wrapped `#01`–`#N` plate ledger capped at `max-height: 76px` (exact 2-row fit with `scroll-padding: 8px` so chips never bisect), and a flex-scrolling PostScript listing (`12px 0 24px` vertical padding).
  - **Bottom Status Bar (`30px`):** Full-width flex bar (`0 16px` padding) pairing live PostScript cursor `(X, Y) pt` and origin reminder on the left with `BBox`, path count, operator count, byte size, and format version (`PS-3.0` / `EPSF-3.0`) on the right.
- **Responsive Structural Shift (`< 960px`):** Collapses into a single-column grid with a 2-row compact top bar (`46px` brand/actions + `36px` equal-width paper/sample selects), a `38px` 2-tab switcher (`キャンバス描画` / `PostScript 出力`) that swaps the workbench and inspector cleanly without horizontal crowding, a wrapped 2-row parameter strip, a full-width bottom tool & ink dock (5-column tool row + single-row swatches + fill row), a horizontally scrollable single-row plate ledger, and a `28px` status bar hiding secondary desktop metadata.
- **Spacing Scale:** Built on a compact `4px` / `6px` / `8px` / `10px` / `14px` / `16px` rhythm tuned for dense creative tooling.

## Elevation & Depth

P2PS uses a hybrid flat-plane and physical-plate elevation strategy. All structural chrome — top bar, tool rail, parameter strip, inspector header, plate ledger, code pane, and status bar — sits completely flat, relying on color-plane contrast and `1px`/`2px` seams rather than shadows. Drop shadow is reserved exclusively to separate the physical cotton-white drawing plate from the stone table beneath it, plus two transient overlay elements (the dismissible empty-state prompt and bottom status toast).

### Shadow Vocabulary
- **Drawing Plate (`--shadow-plate`)** (`box-shadow: 0 14px 30px rgba(27, 42, 61, 0.14), 0 2px 6px rgba(27, 42, 61, 0.08)`): Soft cool-slate ambient and contact shadow lifting `.plate-frame` off the warm stone bed.
- **Empty-State Card** (`box-shadow: 0 6px 18px rgba(27, 42, 61, 0.08)`): Gentle elevation separating the centered initial onboarding card from the gridded plate behind it.
- **Status Toast** (`box-shadow: 0 8px 20px rgba(20, 33, 49, 0.25)`): Grounds the transient dark-slate confirmation toast floating `40px` above the bottom edge (`36px` on mobile).
- **Active Swatch Ring** (`box-shadow: 0 0 0 2px #a34d20`): Crisp non-blurring exterior ring around the white inner border of the selected ink swatch.

### Named Rules
**The Physical Plate Lift Rule.** Chrome panels, toolbars, and the PostScript inspector stay flat at rest; drop shadows appear only on the physical drawing plate and transient overlays so the canvas remains the unmistakable focal plane.

## Shapes

The system contrasts razor-sharp folio paper surfaces with compact, utilitarian control corners:

- **Sharp Sheet Geometry (`0px`):** Drawing plate, top/left point rulers, structural command/status bars, and interactive PostScript code blocks keep square `0px` corners to read as cut archival plates and galley proofs.
- **Utilitarian Control Radius (`4px`):** Header buttons, selects, tool rail tiles, fill toggle, segmented control shells, workbench toggle chips, empty-state onboarding card, and floating toasts all share a restrained `4px` corner radius.
- **Compact Chip & Swatch Radius (`3px`):** Dense `22px`–`26px` elements — ink swatches, themed native color pickers, and `#01`–`#N` plate ledger chips — tighten to `3px`.
- **Micro Indicators (`10px` pill / `50%` circle):** Reserved strictly for the mobile tab path-count badge (`10px`) and the `8px` stroke-color dot inside ledger chips (`50%`).
- **Border Hierarchy & Motion:** `1px` crisp hairlines (`#c9c1b2` / `#dbd4c6` on stone, `#415b7a` on slate) define controls and plate edges; `2px` structural seams (`#a34d20` under top bar, `#1b2a3d` left of code pane) anchor primary zones. State transitions use a calm ease-out curve (`cubic-bezier(0.22, 1, 0.36, 1)`) at `120ms`–`180ms`, with a `1px` vertical press on header buttons, `scale(1.1)` hover cue on ink swatches, and full `@media (prefers-reduced-motion: reduce)` collapse to `0.01ms`.

## Components

### Buttons
Compact, tactile drafting-bar actions with crisp `1px` framing and immediate state feedback.
- **Shape:** Utilitarian slight rounding (`4px` radius), `32px` height desktop (`31px` mobile), `0 11px` padding (`0 7px` mobile), `6px` icon-label gap.
- **Primary (`.ps` Export):** Copperplate Umber (`#a34d20`) fill and border, `#ffffff` bold text (`600`), darkening to `#8c3d16` on hover.
- **Chrome Default (Undo, Redo, Copy, `.eps` Export):** Prussian Slate Mid (`#22344a`) fill, `#415b7a` border, `#f6f3ec` text; hovers to `#2e4560` with `#c6d7ea` border; depresses `translateY(1px)` on `:active`; dims to `opacity: 0.45` with `not-allowed` cursor when disabled.
- **Copy Success Flash:** Temporarily switches to Archival Pine (`#1f6344`) fill and border with `#ffffff` text for `1600ms`.
- **Isolated Two-Step Danger (Clear):** Separated behind a `1px` `#415b7a` vertical rule; rests with transparent fill and muted rose border/text; first click arms (`is-armed`) to solid Vermilion (`#c43b31`) with `#ffffff` bold text (`もう一度押して消去`) for `3200ms` before auto-disarming.
- **Empty-Plate Outline Action:** Light workbench button (`36px` height, `0 16px` padding, `#ffffff` fill, `1px solid #415b7a` border, `#1b2a3d` semibold text) inverting to solid `#1b2a3d` with `#ffffff` text on hover.

### Tool Rail Tiles & Ink Swatches
Quiet dark-slate vertical tool stack that elevates only the currently active drawing instrument in copperplate umber.
- **Tool Tile:** `58px × 50px` (`100% × 42px` in mobile 5-column dock), `4px` radius, `20px` inline stroke SVG (`1.75` stroke-width) stacked over `11.5px` label (`3px` gap). Transparent with `#c6d7ea` at rest; `#2e4560` hover; solid `#a34d20` with `#ffffff` label and subtle copper edge when active.
- **Archival Ink Swatches:** `22px × 22px` (`24px` mobile) squares (`3px` radius) arranged in a 2-column grid (`6px` gap) with `2px solid #415b7a` resting border; hover scales `1.1` with `#f6f3ec` border; active shows a `#ffffff` inner border plus `0 0 0 2px #a34d20` exterior halo.
- **Themed Color Pickers:** Native `<input type="color">` stripped of OS white chrome (`appearance: none`, `46px × 24px` desktop, `3px` radius, `1.5px solid #415b7a` border, `0` swatch wrapper padding).
- **Shape Fill Toggle:** `58px × 44px` (`auto × 30px` horizontal on mobile), `4px` radius, `#1b2a3d` resting fill with `#415b7a` border; highlights border when rectangle/ellipse tool is active (`is-relevant`), and shifts to Archival Steel (`#335c81`) with `#ffffff` text when enabled.

### Segmented Controls & Toggle Chips
Crisp dual-state switches distinguishing PostScript output geometry and inspector view modes.
- **Segmented Control:** `4px`-rounded container (`1px solid #c9c1b2` default, `1px solid #335c81` steel variant) wrapping monospace buttons (`4px 9px` padding, `0.78rem`, `1px` internal divider). Active segment fills with `#1b2a3d` (`curveto`/`lineto`) or `#335c81` (`.ps`/`.eps`) and `#ffffff` semibold text.
- **Toggle Chip (`グリッド`, `BBox`, `注釈`):** `28px` height (`26px` mobile), `0 9px` padding, `4px` radius, `#ffffff` fill, `1px solid #c9c1b2` border, `#334254` text. Active state shifts to `#e6eef4` fill, `#335c81` border, and `#21486b` semibold text.

### Inputs / Fields
Compact native controls tuned to their host plane without custom dropdown bloat.
- **Chrome Selects (Paper Preset, Sample Loader):** `32px` height, `0 10px` padding, `4px` radius, `#22344a` fill, `1px solid #415b7a` border, `#f6f3ec` text (`0.8rem`); hover shifts to `#2e4560` and `#c6d7ea` border.
- **Workbench Select (Line Cap):** `28px` height, `0 8px` padding, `4px` radius, `#ffffff` fill, `1px solid #c9c1b2` border, `#182330` text (`0.78rem`).
- **Range Sliders (Stroke Width / Eraser Radius, Simplification):** `82px` width (`66px` mobile) styled with `accent-color: #335c81`, always paired with a tabular monospace `<output>` (`min-width: 44px`, e.g., `2.5 pt`).
- **Focus Ring (Global):** `2px solid #a34d20` with `2px` offset on `:focus-visible`.

### Plate Ledger Chips (Signature Component)
Numbered archival catalog tags (`#01 矩形`, `#02 楕円`, …) linking every canvas object directly to its PostScript path block.
- **Structure:** Split `26px`-tall chip (`3px` radius, `#ffffff` fill, `1px solid #c9c1b2` border) containing a main focus button (`0 8px` padding, `8px` circular ink dot + `11.5px` tabular monospace label) and a `24px` inline delete button (`1px solid #dbd4c6` left divider, `11px` inline SVG `×`).
- **States:** Hovering either the chip or its corresponding PostScript block tints the chip to `#f4e6db` with `#a34d20` border and highlights the stroke on canvas; selecting fills the chip with `#a34d20` and `#ffffff` bold text while smoothly scrolling the code block into view. Delete hover turns `#fce8e6` / `#c43b31` (or `#8c3d16` / `#ffffff` when selected).

### Live PostScript Code Blocks & Syntax Tinting (Signature Component)
Interactive galley-proof source listing where every committed stroke is an inspectable, hoverable block.
- **Block Geometry:** Full-width `0px`-corner rows (`6px 16px` padding, `1px` transparent top/bottom borders) separated by `2px` vertical spacing between path blocks; header and footer blocks separate via `1px solid #dbd4c6`.
- **States:** Hovered block shifts to warm blush fill with `#ddb59b` top/bottom borders; selected block shifts to `#f4e6db` with `#a34d20` top/bottom borders; actively dragged draft stroke shows `#e6eef4` fill with steel top/bottom borders.
- **Syntax Ink Tinting:** All tokens maintain `>= 5.0:1` contrast on both `#faf8f3` and `#f4e6db`: PostScript keywords (`#21486b`, `600`), color operators (`#8c3d16`, `600`), DSC headers (`600` deep copper), `%` comments (`#4d5b6c`), and numeric coordinates (`#182330`).

### Drawing Plate with Point Rulers & Origin Crosshair (Signature Component)
The physical centerpiece uniting browser WYSIWYG painting with PostScript's bottom-left point coordinate system.
- **Rulers & Grid:** `26px` top (`0 → widthPt`) and bottom-up left (`0 → heightPt`) canvas rulers on `#f3efe6` vellum with `100 pt` major ticks, `20 pt` minor ticks, and live `1.5px` `#a34d20` pointer tracking ticks. Optional coordinate grid anchors strictly to bottom-left `(0, 0) pt`.
- **Origin & Selection Overlays:** Bottom-left corner carries an `18px` L-shaped `#a34d20` axis vector, `2.5px` origin dot, and translucent `+ (0, 0) pt` monospace badge. Highlighted strokes render a translucent copper halo (`lw + 8px`), `1px` dashed `#a34d20` bounds, `#a34d20` `#NN` plate tag, white-filled `#a34d20` anchor vertices, and `#335c81` cubic Bézier control handles (`curveto` mode). Optional `%%BoundingBox` overlay draws a dashed `#335c81` frame with coordinate pill.

### Navigation & Feedback
- **Mobile View Switcher (`< 960px`):** Full-width 2-column `38px` tab bar (`#22344a` resting, `#1b2a3d` active with `2px solid #a34d20` bottom border and `#ffffff` text) featuring a `10px`-radius monospace item counter badge (`#2e4560` resting, `#a34d20` active).
- **Floating Toast:** Bottom-centered non-blanketing pill (`#1b2a3d` fill, `1px solid #415b7a` border, `4px` radius, `6px 14px` padding) sliding up `8px` into view for `2600ms` and auto-dismissing immediately when the user starts drawing or undoing.

## Do's and Don'ts

### Do:
- **Do** keep Copperplate Umber (`#a34d20`) exclusive to active tool selection, primary `.ps` export, focus rings, the bottom-left `(0, 0) pt` origin marker, and 1:1 stroke/code cross-highlighting; assign Archival Steel (`#335c81`) to technical switches, resting sliders, and PostScript operators.
- **Do** enforce `font-variant-numeric: tabular-nums` and the monospace stack on every live coordinate, point measurement, plate index, status counter, and PostScript code block.
- **Do** preserve `0px` square edges on the drawing plate, point rulers, and PostScript code blocks, paired with uniform `4px` (`3px` on dense swatches/ledger chips) radii on interactive controls.
- **Do** synchronize hover and selection across all three surfaces simultaneously — plate ledger chip, PostScript code block, and canvas stroke overlay.
- **Do** isolate destructive actions behind a vertical divider and two-step arming (`全消去` → `もう一度押して消去`) instead of interrupting workflows with modal confirmation dialogs.
- **Do** preserve zero-scroll `100dvh` viewport framing on desktop (`>= 960px`) and switch structurally to tabbed Canvas/PostScript views with a compact bottom dock below `960px`.

### Don't:
- **Don't** replace the warm archival stone workbench (`#e8e2d5`) or cotton-white drawing plate (`#ffffff`) with a dark-charcoal IDE or Figma-clone canvas.
- **Don't** add external webfont CDN imports or build-step tooling that break offline static execution.
- **Don't** apply drop shadows to flat chrome panels, tool rails, or inspector panes; reserve `--shadow-plate` for the physical drawing plate and light ambient shadows for transient overlays.
- **Don't** tint resting sliders, grid toggles, or `.ps`/`.eps` format switches in Copperplate Umber — keep resting technical controls neutral or Archival Steel.
- **Don't** leave raw OS white chrome frames on native `<input type="color">` pickers or substitute glyph/icon fonts for inline stroke SVGs (`1.75` stroke-width).
