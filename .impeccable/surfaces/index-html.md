---
version: 1
slug: "index-html"
primary_target: "index.html"
related_targets: []
---

# Surface Brief — index.html

- **Scope**: P2PP single-page web studio (`index.html`) — paint canvas + real-time PostScript (`.ps` / `.eps`) generator.
- **Mode**: Operate
- **Audience & Task**: Developers, students, TeX/Ghostscript users, and creators who draw lines/shapes in the browser and immediately inspect, copy, or export valid PostScript / EPS code.
- **Constraints**: Zero-build static HTML / CSS / Vanilla JS (ES Modules), relative paths for GitHub Pages deployment, mouse + touch/stylus pointer support, valid PostScript Level 2 / EPSF-3.0 output with bottom-left `(0, 0)` origin in points (`pt`).

## Direction contract

THESIS: Every stroke drawn on the canvas is catalogued as a numbered archival print plate entry (`#01`, `#02`, …) synced 1:1 with live PostScript path blocks, refusing the generic dark-charcoal Figma/VS Code clone and bare pastel MS Paint default.

OWN-WORLD: Archival Print Folio — deep Prussian slate command header and tool rail (`#1b2a3d` / `#22344a`), warm archival stone workbench (`#e8e2d5`) holding a pure cotton-white drawing plate (`#ffffff`) with crisp hairline plate edges (`#c9c1b2`), copperplate umber (`#b85c2b`) exclusively for active tool selection, bottom-left `(0, 0)` origin crosshairs, and active stroke highlight, paired with archival steel (`#335c81`) for PostScript operators and format switches; workhorse Japanese+Latin UI sans (`BIZ UDPGothic` / `Inter` / system sans) and tabular monospace (`JetBrains Mono` / `Consolas`) for coordinates and PostScript code. Flat surface-plane separation replaces timid gray-on-gray borders, double labeling is eliminated, and active tool/stroke focus elevates cleanly over quiet neighbors.

STORY: The visitor sees a drawable white plate ready immediately alongside live PostScript code, sketches lines or geometric shapes using familiar paint tools (pen, line, rectangle, ellipse, fill toggle, eraser, color swatches, stroke width, undo/redo, grid), watches the numbered plate ledger and valid PostScript (`moveto`/`lineto`/`curveto`/`arc`/`stroke`/`fill`) update on every stroke with real-time hover cross-highlighting between plate strokes and code blocks, switches between smooth Bézier (`curveto`) and polyline (`lineto`) or `.ps` / `.eps`, and copies or downloads the file in one click.

FIRST VIEWPORT: 100vh full-bleed application grid with zero outer page scroll: 52px Prussian-slate top command bar (`P2PP` wordmark, paper/canvas preset selector, Undo/Redo, sample plate loader, isolated Clear button, Copy, `.ps` primary export, `.eps` export), 72px left Prussian-slate tool rail (Pen, Line, Rect, Ellipse, Eraser, Fill/Stroke mode, ink color swatches + custom picker), central warm-stone workbench containing a compact parameter strip (stroke width `pt`, curve mode `curveto`/`lineto`, smoothing tolerance, grid toggle, origin readout) and the centered cotton-white drawing plate with visible `+ (0, 0) pt` bottom-left origin crosshair and point rulers, 430px right live PostScript pane (header with `.ps`/`.eps` toggle + syntax-comment toggle, numbered stroke plate ledger `#01`..`#N` with hover/click focus & delete, and live syntax-tinted PostScript listing where hovering or clicking a block highlights the matching stroke on canvas), and a 30px Prussian-slate status bar (live PostScript cursor `(X, Y) pt`, path/operator count, byte size, BoundingBox). On narrow viewports (`< 960px`), the layout collapses structurally to compact top bar + full-width canvas + tabbed/stacked tool strip and PostScript drawer so drawing stays unobstructed.

FORM: Archival Print Folio (candidate #7 of 7 grounded directions, raised by flat-plane separation from `aww2-zoo-gardens-guide-map`, active focus elevation from `pop-culture-shelf-streaming-title-card-wall`, and zero redundant labeling from `brand-identity-canon-saville-catalog-sleeve`), seed:e0fb484f7dbd5644.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
