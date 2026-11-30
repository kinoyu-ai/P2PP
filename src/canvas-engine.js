/**
 * High-DPI Canvas rendering engine & pointer interaction controller for P2PS.
 *
 * All stored drawing objects use PostScript page coordinates:
 *   x in [0, widthPt] (left -> right)
 *   y in [0, heightPt] (bottom -> top)
 *
 * Rendering converts PS coordinates to canvas CSS pixels on the fly, ensuring
 * exact WYSIWYG parity with compiled PostScript output at any viewport zoom.
 */

import {
  dedupePoints,
  simplifyRDP,
  pointsToCubicBeziers,
  snapAngle45,
  constrainSquare,
  getItemBounds,
  hitTestShape,
  eraseFromFreehand,
} from './geometry.js';

const LINECAP_MAP = ['butt', 'round', 'square'];
const LINEJOIN_MAP = ['miter', 'round', 'bevel'];

export class PlateCanvasEngine {
  constructor({
    canvas,
    rulerTop,
    rulerLeft,
    stageEl,
    plateFrameEl,
    callbacks,
  }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.rulerTop = rulerTop;
    this.rulerLeft = rulerLeft;
    this.stageEl = stageEl;
    this.plateFrameEl = plateFrameEl;
    this.callbacks = callbacks;

    this.scale = 1;
    this.cssWidth = 640;
    this.cssHeight = 480;

    // Active gesture state
    this.isPointerDown = false;
    this.activePointerId = null;
    this.draftItem = null;
    this.dragStartPs = null;
    this.cursorPs = null;
    this.eraserDirty = false;

    this.state = null;

    this._bindEvents();
  }

  setState(state) {
    const sizeChanged =
      !this.state ||
      this.state.widthPt !== state.widthPt ||
      this.state.heightPt !== state.heightPt;
    this.state = state;
    if (sizeChanged) {
      this.resize();
    } else {
      this.render();
    }
  }

  psToCanvas(pt) {
    const h = this.state.heightPt;
    return {
      x: pt.x * this.scale,
      y: (h - pt.y) * this.scale,
    };
  }

  canvasToPs(px, py) {
    const w = this.state.widthPt;
    const h = this.state.heightPt;
    return {
      x: Math.max(0, Math.min(w, px / this.scale)),
      y: Math.max(0, Math.min(h, h - py / this.scale)),
    };
  }

  getEventPsPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    return this.canvasToPs(px, py);
  }

  resize() {
    if (!this.state || !this.stageEl) return;
    const rect = this.stageEl.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;

    const rulerPad = 26;
    const outerPad = rect.width < 520 ? 16 : 36;
    const maxW = Math.min(rect.width, window.innerWidth);
    const availW = Math.max(180, maxW - outerPad - rulerPad);
    const availH = Math.max(160, rect.height - outerPad - rulerPad);

    const wPt = this.state.widthPt;
    const hPt = this.state.heightPt;
    const rawScale = Math.min(availW / wPt, availH / hPt);
    // Cap scale slightly so plates never look awkwardly giant on ultrawide monitors
    this.scale = Math.max(0.25, Math.min(rawScale, 1.8));

    this.cssWidth = Math.round(wPt * this.scale);
    this.cssHeight = Math.round(hPt * this.scale);

    const dpr = Math.min(window.devicePixelRatio || 1, 3);

    this.canvas.style.width = `${this.cssWidth}px`;
    this.canvas.style.height = `${this.cssHeight}px`;
    this.canvas.width = Math.max(1, Math.round(this.cssWidth * dpr));
    this.canvas.height = Math.max(1, Math.round(this.cssHeight * dpr));

    if (this.plateFrameEl) {
      this.plateFrameEl.style.width = `${this.cssWidth + rulerPad}px`;
      this.plateFrameEl.style.height = `${this.cssHeight + rulerPad}px`;
    }

    if (this.rulerTop) {
      this.rulerTop.style.width = `${this.cssWidth}px`;
      this.rulerTop.style.height = `${rulerPad}px`;
      this.rulerTop.width = Math.max(1, Math.round(this.cssWidth * dpr));
      this.rulerTop.height = Math.max(1, Math.round(rulerPad * dpr));
    }

    if (this.rulerLeft) {
      this.rulerLeft.style.width = `${rulerPad}px`;
      this.rulerLeft.style.height = `${this.cssHeight}px`;
      this.rulerLeft.width = Math.max(1, Math.round(rulerPad * dpr));
      this.rulerLeft.height = Math.max(1, Math.round(this.cssHeight * dpr));
    }

    this.render();
  }

  _bindEvents() {
    this.canvas.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this._onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this._onPointerUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this._onPointerUp(e));
    this.canvas.addEventListener('pointerleave', () => {
      if (!this.isPointerDown) {
        this.cursorPs = null;
        this.callbacks.onCursorMove?.(null);
        this.renderRulers();
        this.render();
      }
    });

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.stageEl);
    this._ro = ro;
  }

  _getEraserRadiusPt() {
    const lw = this.state?.lineWidth || 2.5;
    return Math.max(7, lw * 2.2 + 5);
  }

  _onPointerDown(e) {
    if (!this.state || e.button !== 0) return;
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.isPointerDown = true;
    this.activePointerId = e.pointerId;

    const pt = this.getEventPsPoint(e);
    this.cursorPs = pt;
    this.dragStartPs = pt;
    this.callbacks.onCanvasInteract?.();
    this.callbacks.onCursorMove?.(pt);

    const tool = this.state.tool;
    const id = `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

    if (tool === 'eraser') {
      this.eraserDirty = false;
      this._applyEraserAt(pt);
      this.render();
      return;
    }

    if (tool === 'pen') {
      this.draftItem = {
        id,
        type: 'freehand',
        points: [pt],
        color: this.state.strokeColor,
        lineWidth: this.state.lineWidth,
        strokeEnabled: true,
        fillEnabled: false,
      };
    } else if (tool === 'line') {
      this.draftItem = {
        id,
        type: 'line',
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        color: this.state.strokeColor,
        lineWidth: this.state.lineWidth,
        strokeEnabled: true,
        fillEnabled: false,
      };
    } else if (tool === 'rect') {
      this.draftItem = {
        id,
        type: 'rect',
        x: pt.x,
        y: pt.y,
        w: 0,
        h: 0,
        color: this.state.strokeColor,
        fillColor: this.state.fillColor,
        lineWidth: this.state.lineWidth,
        strokeEnabled: this.state.strokeEnabled,
        fillEnabled: this.state.fillEnabled,
      };
    } else if (tool === 'ellipse') {
      this.draftItem = {
        id,
        type: 'ellipse',
        cx: pt.x,
        cy: pt.y,
        rx: 0,
        ry: 0,
        color: this.state.strokeColor,
        fillColor: this.state.fillColor,
        lineWidth: this.state.lineWidth,
        strokeEnabled: this.state.strokeEnabled,
        fillEnabled: this.state.fillEnabled,
      };
    }

    this.callbacks.onDraftChange?.(this.draftItem);
    this.render();
  }

  _onPointerMove(e) {
    if (!this.state) return;
    const pt = this.getEventPsPoint(e);
    this.cursorPs = pt;
    this.callbacks.onCursorMove?.(pt);
    this.renderRulers();

    if (!this.isPointerDown || e.pointerId !== this.activePointerId) {
      if (this.state.tool === 'eraser') {
        this.render();
      }
      return;
    }

    if (this.state.tool === 'eraser') {
      this._applyEraserAt(pt);
      this.render();
      return;
    }

    if (!this.draftItem) return;

    if (this.draftItem.type === 'freehand') {
      const pts = this.draftItem.points;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 1.2) {
        pts.push(pt);
      }
    } else if (this.draftItem.type === 'line') {
      const target = e.shiftKey ? snapAngle45(this.dragStartPs, pt) : pt;
      this.draftItem.x2 = target.x;
      this.draftItem.y2 = target.y;
    } else if (this.draftItem.type === 'rect') {
      const target = e.shiftKey ? constrainSquare(this.dragStartPs, pt) : pt;
      this.draftItem.x = this.dragStartPs.x;
      this.draftItem.y = this.dragStartPs.y;
      this.draftItem.w = target.x - this.dragStartPs.x;
      this.draftItem.h = target.y - this.dragStartPs.y;
    } else if (this.draftItem.type === 'ellipse') {
      const target = e.shiftKey ? constrainSquare(this.dragStartPs, pt) : pt;
      this.draftItem.cx = (this.dragStartPs.x + target.x) / 2;
      this.draftItem.cy = (this.dragStartPs.y + target.y) / 2;
      this.draftItem.rx = Math.abs(target.x - this.dragStartPs.x) / 2;
      this.draftItem.ry = Math.abs(target.y - this.dragStartPs.y) / 2;
    }

    this.callbacks.onDraftChange?.(this.draftItem);
    this.render();
  }

  _onPointerUp(e) {
    if (!this.isPointerDown || e.pointerId !== this.activePointerId) return;
    if (this.canvas.hasPointerCapture(e.pointerId)) {
      this.canvas.releasePointerCapture(e.pointerId);
    }
    this.isPointerDown = false;
    this.activePointerId = null;

    if (this.state.tool === 'eraser') {
      if (this.eraserDirty) {
        this.callbacks.onEraseComplete?.();
      }
      this.eraserDirty = false;
      this.render();
      return;
    }

    const finished = this.draftItem;
    this.draftItem = null;
    this.dragStartPs = null;

    if (!finished) return;

    // Validate minimum geometry before committing
    let valid = true;
    if (finished.type === 'line') {
      valid = Math.hypot(finished.x2 - finished.x1, finished.y2 - finished.y1) >= 1.5;
    } else if (finished.type === 'rect') {
      valid = Math.abs(finished.w) >= 1.5 && Math.abs(finished.h) >= 1.5;
    } else if (finished.type === 'ellipse') {
      valid = Math.abs(finished.rx) >= 1.5 && Math.abs(finished.ry) >= 1.5;
    } else if (finished.type === 'freehand') {
      valid = finished.points.length >= 1;
    }

    if (valid) {
      this.callbacks.onCommitItem?.(finished);
    } else {
      this.callbacks.onDraftChange?.(null);
      this.render();
    }
  }

  _applyEraserAt(pt) {
    const radius = this._getEraserRadiusPt();
    const items = this.state.items;
    let changed = false;
    const nextItems = [];

    for (const item of items) {
      if (item.type === 'freehand') {
        const res = eraseFromFreehand(item.points, pt, radius);
        if (res.modified) {
          changed = true;
          res.segments.forEach((seg, idx) => {
            nextItems.push({
              ...item,
              id: idx === 0 ? item.id : `${item.id}-s${idx}-${Date.now().toString(36).slice(-3)}`,
              points: seg,
            });
          });
        } else {
          nextItems.push(item);
        }
      } else {
        if (hitTestShape(item, pt, radius)) {
          changed = true;
        } else {
          nextItems.push(item);
        }
      }
    }

    if (changed) {
      if (!this.eraserDirty) {
        this.callbacks.onEraseStart?.();
        this.eraserDirty = true;
      }
      this.callbacks.onEraseLiveUpdate?.(nextItems);
    }
  }

  render() {
    if (!this.state) return;
    const ctx = this.ctx;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Pure cotton-white drawing plate
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

    // Optional PostScript coordinate grid (anchored to bottom-left 0,0)
    if (this.state.showGrid) {
      this._drawGrid(ctx);
    }

    // Optional live BoundingBox overlay
    if (this.state.showBBox && this.state.lastCompile?.hasContent) {
      this._drawBoundingBox(ctx, this.state.lastCompile.bbox);
    }

    const activeHighlightId = this.state.hoveredId || this.state.selectedId;

    // Render committed items
    this.state.items.forEach((item, index) => {
      const isHighlighted = item.id === activeHighlightId;
      this._drawItem(ctx, item, false, isHighlighted, index);
    });

    // Render active draft item on top
    if (this.draftItem) {
      this._drawItem(ctx, this.draftItem, true, false, this.state.items.length);
    }

    // Bottom-left PostScript origin crosshair
    this._drawOriginMarker(ctx);

    // Eraser circular brush cursor
    if (this.state.tool === 'eraser' && this.cursorPs) {
      this._drawEraserCursor(ctx, this.cursorPs);
    }

    this.renderRulers();
  }

  _drawGrid(ctx) {
    const wPt = this.state.widthPt;
    const hPt = this.state.heightPt;
    const minorStep = 20;
    const majorStep = 100;

    ctx.save();
    ctx.lineWidth = 1;

    // Vertical lines (X from 0 to wPt)
    for (let x = minorStep; x < wPt; x += minorStep) {
      const cx = Math.round(x * this.scale) + 0.5;
      ctx.strokeStyle = x % majorStep === 0 ? '#e3ddd0' : '#f1ede4';
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, this.cssHeight);
      ctx.stroke();
    }

    // Horizontal lines (Y from 0 at bottom upward to hPt)
    for (let y = minorStep; y < hPt; y += minorStep) {
      const cy = Math.round((hPt - y) * this.scale) + 0.5;
      ctx.strokeStyle = y % majorStep === 0 ? '#e3ddd0' : '#f1ede4';
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(this.cssWidth, cy);
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawBoundingBox(ctx, bbox) {
    const p1 = this.psToCanvas({ x: bbox.llx, y: bbox.ury });
    const p2 = this.psToCanvas({ x: bbox.urx, y: bbox.lly });
    const x = Math.round(p1.x) + 0.5;
    const y = Math.round(p1.y) + 0.5;
    const w = Math.max(1, Math.round(p2.x - p1.x));
    const h = Math.max(1, Math.round(p2.y - p1.y));

    ctx.save();
    ctx.strokeStyle = '#335c81';
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);

    const label = `%%BoundingBox: ${bbox.llx} ${bbox.lly} ${bbox.urx} ${bbox.ury}`;
    ctx.font = '600 10px "JetBrains Mono", Consolas, monospace';
    const tw = ctx.measureText(label).width;
    const lx = Math.max(4, Math.min(this.cssWidth - tw - 12, x));
    const ly = y > 18 ? y - 16 : y + 4;
    ctx.fillStyle = 'rgba(245, 241, 232, 0.94)';
    ctx.fillRect(lx, ly, tw + 8, 14);
    ctx.fillStyle = '#264b6d';
    ctx.fillText(label, lx + 4, ly + 10.5);
    ctx.restore();
  }

  _drawOriginMarker(ctx) {
    ctx.save();
    const ox = 0.5;
    const oy = this.cssHeight - 0.5;

    // Subtle L-shaped axis vectors along bottom-left corner
    ctx.strokeStyle = '#a34d20';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ox + 1, oy - 18);
    ctx.lineTo(ox + 1, oy - 1);
    ctx.lineTo(ox + 18, oy - 1);
    ctx.stroke();

    ctx.fillStyle = '#a34d20';
    ctx.beginPath();
    ctx.arc(ox + 2, oy - 2, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawEraserCursor(ctx, pt) {
    const c = this.psToCanvas(pt);
    const r = this._getEraserRadiusPt() * this.scale;
    ctx.save();
    ctx.strokeStyle = '#a34d20';
    ctx.fillStyle = 'rgba(163, 77, 32, 0.08)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  _traceItemPath(ctx, item, isDraft) {
    const curveMode = this.state.curveMode;
    const tol = this.state.simplifyTolerance;

    if (item.type === 'freehand') {
      const raw = dedupePoints(item.points);
      if (raw.length === 0) return { isDot: false, vertices: [] };

      const pts = isDraft ? raw : simplifyRDP(raw, tol);
      if (pts.length === 1) {
        const c = this.psToCanvas(pts[0]);
        const r = Math.max(0.5, (item.lineWidth || 2) / 2) * this.scale;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        return { isDot: true, vertices: pts };
      }

      ctx.beginPath();
      const first = this.psToCanvas(pts[0]);
      ctx.moveTo(first.x, first.y);

      if (curveMode === 'curveto' && !isDraft) {
        const segs = pointsToCubicBeziers(pts);
        for (const s of segs) {
          const cp1 = this.psToCanvas(s.cp1);
          const cp2 = this.psToCanvas(s.cp2);
          const end = this.psToCanvas(s.end);
          ctx.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, end.x, end.y);
        }
      } else {
        for (let i = 1; i < pts.length; i++) {
          const p = this.psToCanvas(pts[i]);
          ctx.lineTo(p.x, p.y);
        }
      }
      return { isDot: false, vertices: pts };
    }

    if (item.type === 'line') {
      const p1 = this.psToCanvas({ x: item.x1, y: item.y1 });
      const p2 = this.psToCanvas({ x: item.x2, y: item.y2 });
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      return { isDot: false, vertices: [{ x: item.x1, y: item.y1 }, { x: item.x2, y: item.y2 }] };
    }

    if (item.type === 'rect') {
      const minX = Math.min(item.x, item.x + item.w);
      const maxX = Math.max(item.x, item.x + item.w);
      const minY = Math.min(item.y, item.y + item.h);
      const maxY = Math.max(item.y, item.y + item.h);
      const topLeft = this.psToCanvas({ x: minX, y: maxY });
      const botRight = this.psToCanvas({ x: maxX, y: minY });
      ctx.beginPath();
      ctx.rect(topLeft.x, topLeft.y, botRight.x - topLeft.x, botRight.y - topLeft.y);
      return {
        isDot: false,
        vertices: [
          { x: minX, y: minY },
          { x: maxX, y: minY },
          { x: maxX, y: maxY },
          { x: minX, y: maxY },
        ],
      };
    }

    if (item.type === 'ellipse') {
      const center = this.psToCanvas({ x: item.cx, y: item.cy });
      const rx = Math.max(0.5, Math.abs(item.rx) * this.scale);
      const ry = Math.max(0.5, Math.abs(item.ry) * this.scale);
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
      return { isDot: false, vertices: [{ x: item.cx, y: item.cy }] };
    }

    return { isDot: false, vertices: [] };
  }

  _drawItem(ctx, item, isDraft, isHighlighted, index) {
    ctx.save();
    ctx.lineCap = LINECAP_MAP[this.state.lineCap] || 'round';
    ctx.lineJoin = LINEJOIN_MAP[this.state.lineJoin] || 'round';

    const { isDot, vertices } = this._traceItemPath(ctx, item, isDraft);

    const strokeEnabled = item.strokeEnabled !== false;
    const fillEnabled = Boolean(item.fillEnabled) && (item.type === 'rect' || item.type === 'ellipse');
    const lwPx = Math.max(0.75, (item.lineWidth || 2) * this.scale);

    // Copperplate-umber focus halo behind highlighted item
    if (isHighlighted && !isDraft) {
      ctx.save();
      ctx.strokeStyle = 'rgba(163, 77, 32, 0.30)';
      ctx.lineWidth = lwPx + 8;
      ctx.stroke();
      ctx.restore();
    }

    if (isDot) {
      ctx.fillStyle = item.color;
      ctx.fill();
    } else {
      if (fillEnabled) {
        ctx.fillStyle = item.fillColor || item.color;
        ctx.fill();
      }
      if (strokeEnabled || !fillEnabled) {
        ctx.strokeStyle = item.color;
        ctx.lineWidth = lwPx;
        ctx.stroke();
      }
    }

    // Highlighted plate badge & simplified anchor points
    if (isHighlighted && !isDraft) {
      const b = getItemBounds(item, this.state.simplifyTolerance, this.state.curveMode);
      if (b) {
        const tl = this.psToCanvas({ x: b.minX, y: b.maxY });
        const br = this.psToCanvas({ x: b.maxX, y: b.minY });
        ctx.save();
        ctx.strokeStyle = '#a34d20';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(
          Math.round(tl.x) - 3.5,
          Math.round(tl.y) - 3.5,
          Math.max(8, Math.round(br.x - tl.x) + 7),
          Math.max(8, Math.round(br.y - tl.y) + 7)
        );
        ctx.setLineDash([]);

        // Draw subtle cubic Bézier control handles for selected curveto freehand strokes
        if (
          item.type === 'freehand' &&
          this.state.curveMode === 'curveto' &&
          vertices.length >= 2 &&
          vertices.length <= 28
        ) {
          const beziers = pointsToCubicBeziers(vertices);
          ctx.save();
          ctx.strokeStyle = 'rgba(51, 92, 129, 0.48)';
          ctx.fillStyle = '#335c81';
          ctx.lineWidth = 1;
          beziers.forEach((seg, si) => {
            const pStart = this.psToCanvas(vertices[si]);
            const pCp1 = this.psToCanvas(seg.cp1);
            const pCp2 = this.psToCanvas(seg.cp2);
            const pEnd = this.psToCanvas(seg.end);
            ctx.beginPath();
            ctx.moveTo(pStart.x, pStart.y);
            ctx.lineTo(pCp1.x, pCp1.y);
            ctx.moveTo(pEnd.x, pEnd.y);
            ctx.lineTo(pCp2.x, pCp2.y);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(pCp1.x, pCp1.y, 1.8, 0, Math.PI * 2);
            ctx.arc(pCp2.x, pCp2.y, 1.8, 0, Math.PI * 2);
            ctx.fill();
          });
          ctx.restore();
        }

        // Draw simplified anchor points for freehand/line so user sees exact PS vertices
        if (vertices.length <= 48) {
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#a34d20';
          ctx.lineWidth = 1.5;
          for (const v of vertices) {
            const c = this.psToCanvas(v);
            ctx.beginPath();
            ctx.arc(c.x, c.y, 3, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }

        // Plate number badge
        const tag = `#${String(index + 1).padStart(2, '0')}`;
        ctx.font = '700 10px "JetBrains Mono", Consolas, monospace';
        const bx = Math.max(2, Math.min(this.cssWidth - 34, tl.x - 4));
        const by = tl.y > 22 ? tl.y - 20 : br.y + 6;
        ctx.fillStyle = '#a34d20';
        ctx.fillRect(bx, by, 28, 15);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(tag, bx + 4, by + 11);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  renderRulers() {
    if (!this.state || !this.rulerTop || !this.rulerLeft) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const wPt = this.state.widthPt;
    const hPt = this.state.heightPt;
    const rulerPad = 26;

    // Choose readable major tick interval in pt
    const major = 100;
    const minor = 20;

    // Top horizontal ruler (0 -> wPt)
    const tctx = this.rulerTop.getContext('2d');
    tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    tctx.fillStyle = '#f3efe6';
    tctx.fillRect(0, 0, this.cssWidth, rulerPad);
    tctx.strokeStyle = '#c9c1b2';
    tctx.lineWidth = 1;
    tctx.beginPath();
    tctx.moveTo(0, rulerPad - 0.5);
    tctx.lineTo(this.cssWidth, rulerPad - 0.5);
    tctx.stroke();

    tctx.font = '500 9.5px "JetBrains Mono", Consolas, monospace';
    tctx.fillStyle = '#4e5b68';
    for (let x = 0; x <= wPt; x += minor) {
      const px = Math.round(x * this.scale) + 0.5;
      const isMajor = x % major === 0;
      const tickH = isMajor ? 9 : 4;
      tctx.strokeStyle = isMajor ? '#8d8578' : '#c9c1b2';
      tctx.beginPath();
      tctx.moveTo(px, rulerPad);
      tctx.lineTo(px, rulerPad - tickH);
      tctx.stroke();
      if (isMajor && px < this.cssWidth - 22) {
        tctx.fillText(String(x), px + 3, 12);
      }
    }

    if (this.cursorPs) {
      const cx = Math.round(this.cursorPs.x * this.scale) + 0.5;
      tctx.strokeStyle = '#a34d20';
      tctx.lineWidth = 1.5;
      tctx.beginPath();
      tctx.moveTo(cx, 0);
      tctx.lineTo(cx, rulerPad);
      tctx.stroke();
    }

    // Left vertical ruler (0 at bottom -> hPt at top — true PostScript Y axis!)
    const lctx = this.rulerLeft.getContext('2d');
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lctx.fillStyle = '#f3efe6';
    lctx.fillRect(0, 0, rulerPad, this.cssHeight);
    lctx.strokeStyle = '#c9c1b2';
    lctx.lineWidth = 1;
    lctx.beginPath();
    lctx.moveTo(rulerPad - 0.5, 0);
    lctx.lineTo(rulerPad - 0.5, this.cssHeight);
    lctx.stroke();

    lctx.font = '500 9px "JetBrains Mono", Consolas, monospace';
    lctx.fillStyle = '#4e5b68';
    for (let y = 0; y <= hPt; y += minor) {
      const py = Math.round((hPt - y) * this.scale) + 0.5;
      const isMajor = y % major === 0;
      const tickW = isMajor ? 9 : 4;
      lctx.strokeStyle = isMajor ? '#8d8578' : '#c9c1b2';
      lctx.beginPath();
      lctx.moveTo(rulerPad, py);
      lctx.lineTo(rulerPad - tickW, py);
      lctx.stroke();
      if (isMajor && py > 10 && py < this.cssHeight - 4) {
        lctx.save();
        lctx.translate(11, py - 2);
        lctx.rotate(-Math.PI / 2);
        lctx.fillText(String(y), 0, 0);
        lctx.restore();
      }
    }

    if (this.cursorPs) {
      const cy = Math.round((hPt - this.cursorPs.y) * this.scale) + 0.5;
      lctx.strokeStyle = '#a34d20';
      lctx.lineWidth = 1.5;
      lctx.beginPath();
      lctx.moveTo(0, cy);
      lctx.lineTo(rulerPad, cy);
      lctx.stroke();
    }
  }
}
