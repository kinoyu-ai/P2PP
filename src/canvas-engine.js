/**
 * High-DPI Canvas rendering engine & pointer interaction controller for P2PS.
 *
 * All stored drawing objects use PostScript page coordinates:
 *   x in [0, widthPt] (left -> right)
 *   y in [0, heightPt] (bottom -> top)
 *
 * Supports magnetic point snapping across all tools, continuous polyline chains,
 * non-destructive freehand resampling preview, and exact WYSIWYG PostScript parity.
 */

import {
  dist,
  processFreehandPoints,
  pointsToCubicBeziers,
  snapAngle45,
  snapOrthoAxis,
  detectOrthoFreehandStroke,
  constrainSquare,
  collectSnapTargets,
  findSnapTarget,
  computeArcFromThreePoints,
  findTextItemAt,
  getItemBounds,
  hitTestShape,
  eraseFromFreehand,
} from './geometry.js';
import { buildCanvasFont } from './fonts.js';
import { renderPostScriptPreview } from './ps-interpreter.js';

const LINECAP_MAP = ['butt', 'round', 'square'];
const LINEJOIN_MAP = ['miter', 'round', 'bevel'];
const SNAP_RADIUS_PX = 14;
const APPROACH_RADIUS_PX = 56;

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
    this.lastOriginX = 0;
    this.lastOriginY = 0;
    this.lastWidthPt = null;
    this.lastHeightPt = null;

    // Active gesture state
    this.isPointerDown = false;
    this.activePointerId = null;
    this.draftItem = null;
    this.polylineDraft = null;
    this.arcDraft = null; // null | { step: 1, p1 } | { step: 2, p1, p2 }
    this.draggingText = null;
    this.lastTextClickTime = 0;
    this.lastTextClickId = null;
    this.dragStartPs = null;
    this.dragStartSnapped = false;
    this.cursorPs = null;
    this.activeSnap = null;
    this.activeAxisSnap = null;
    this.eraserDirty = false;
    this.lastPolylineTapTime = 0;
    this.lastPolylineTapPt = null;
    this.shiftHeld = false;

    this.state = null;

    this._bindEvents();
  }

  _getViewport(state = this.state) {
    if (!state) return { originX: 0, originY: 0, widthPt: 640, heightPt: 480 };
    if (state.mode === 'preview' && state.previewResult?.page) {
      const p = state.previewResult.page;
      return {
        originX: p.originX || 0,
        originY: p.originY || 0,
        widthPt: p.widthPt || state.widthPt,
        heightPt: p.heightPt || state.heightPt,
      };
    }
    return {
      originX: 0,
      originY: 0,
      widthPt: state.widthPt,
      heightPt: state.heightPt,
    };
  }

  setState(state) {
    const vp = this._getViewport(state);
    const sizeChanged =
      this.lastOriginX !== vp.originX ||
      this.lastOriginY !== vp.originY ||
      this.lastWidthPt !== vp.widthPt ||
      this.lastHeightPt !== vp.heightPt;
    this.state = state;
    this.lastOriginX = vp.originX;
    this.lastOriginY = vp.originY;
    this.lastWidthPt = vp.widthPt;
    this.lastHeightPt = vp.heightPt;
    if (sizeChanged) {
      this.resize();
    } else {
      this.render();
    }
  }

  hasActivePolyline() {
    return Boolean(this.polylineDraft && this.polylineDraft.points.length > 0);
  }

  hasActiveArc() {
    return Boolean(this.arcDraft);
  }

  cancelArc() {
    if (!this.arcDraft) return false;
    this.arcDraft = null;
    this.clearSnap();
    this.callbacks.onArcStateChange?.(null);
    this.callbacks.onDraftChange?.(null);
    this.render();
    return true;
  }

  getActivePolylineCount() {
    return this.polylineDraft ? this.polylineDraft.points.length : 0;
  }

  clearSnap() {
    if (!this.activeSnap && !this.activeAxisSnap) return;
    this.activeSnap = null;
    this.activeAxisSnap = null;
    this.callbacks.onCursorMove?.(this.cursorPs, null, null);
  }

  commitPolyline(forceClose = false) {
    if (!this.polylineDraft) return false;
    const pts = this.polylineDraft.points;
    const closed = forceClose && pts.length >= 3;
    const item = {
      ...this.polylineDraft,
      points: pts.map((p) => ({ x: p.x, y: p.y })),
      closed,
    };
    this.polylineDraft = null;
    this.clearSnap();
    this.callbacks.onPolylineStateChange?.(null);

    if (item.points.length >= 2) {
      this.callbacks.onCommitItem?.(item);
      return true;
    }
    this.callbacks.onDraftChange?.(null);
    this.render();
    return false;
  }

  undoPolylineVertex() {
    if (!this.polylineDraft) return false;
    this.polylineDraft.points.pop();
    this.clearSnap();
    if (this.polylineDraft.points.length === 0) {
      this.polylineDraft = null;
      this.callbacks.onPolylineStateChange?.(null);
      this.callbacks.onDraftChange?.(null);
    } else {
      this.callbacks.onPolylineStateChange?.(this.polylineDraft);
      this.callbacks.onDraftChange?.(this._buildPolylinePreviewDraft());
    }
    this.render();
    return true;
  }

  cancelPolyline() {
    if (!this.polylineDraft) return false;
    this.polylineDraft = null;
    this.clearSnap();
    this.callbacks.onPolylineStateChange?.(null);
    this.callbacks.onDraftChange?.(null);
    this.render();
    return true;
  }

  _buildPolylinePreviewDraft() {
    if (!this.polylineDraft || this.polylineDraft.points.length < 2) return null;
    return {
      ...this.polylineDraft,
      points: this.polylineDraft.points.map((p) => ({ x: p.x, y: p.y })),
      closed: false,
    };
  }

  psToCanvas(pt) {
    const { originX, originY, heightPt } = this._getViewport();
    return {
      x: (pt.x - originX) * this.scale,
      y: (originY + heightPt - pt.y) * this.scale,
    };
  }

  canvasToPs(px, py) {
    const { originX, originY, widthPt, heightPt } = this._getViewport();
    return {
      x: Math.max(originX, Math.min(originX + widthPt, originX + px / this.scale)),
      y: Math.max(originY, Math.min(originY + heightPt, originY + heightPt - py / this.scale)),
    };
  }

  getEventPsPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    return this.canvasToPs(px, py);
  }

  _getSnapTargets(excludeId = null) {
    if (!this.state || !this.state.snapEnabled || this.state.tool === 'eraser') {
      return [];
    }
    const targets = collectSnapTargets(this.state.items, this.state.sampleStep, excludeId);

    // Add active polyline start point so users can snap-close a polygon effortlessly
    if (this.polylineDraft && this.polylineDraft.points.length >= 3) {
      const start = this.polylineDraft.points[0];
      targets.push({
        x: start.x,
        y: start.y,
        kind: 'close',
        label: '始点・閉じる',
        priority: 0,
      });
    }

    // Add active polyline existing vertices (excluding the immediately previous vertex)
    if (this.polylineDraft && this.polylineDraft.points.length >= 2) {
      for (let i = 1; i < this.polylineDraft.points.length - 1; i++) {
        const p = this.polylineDraft.points[i];
        targets.push({ x: p.x, y: p.y, kind: 'vertex', label: '頂点', priority: 1 });
      }
    }

    // Allow snapping a freehand stroke's end back to its own start point for closed loops
    if (
      this.draftItem &&
      this.draftItem.type === 'freehand' &&
      this.draftItem.points.length > 10
    ) {
      const s = this.draftItem.points[0];
      const cur = this.draftItem.points[this.draftItem.points.length - 1];
      if (dist(s, cur) > 12 / this.scale) {
        targets.push({ x: s.x, y: s.y, kind: 'close', label: '始点に繋ぐ', priority: 1 });
      }
    }

    return targets;
  }

  _resolvePoint(rawPt, { altKey = false, shiftKey = false, anchorPt = null, mode = 'free', excludeId = null } = {}) {
    if (!this.state) return { pt: rawPt, snap: null, axisSnap: null };

    let candidate = rawPt;
    let axisSnap = null;

    if (shiftKey && anchorPt) {
      if (mode === 'angle45') {
        candidate = snapAngle45(anchorPt, rawPt);
        const dx = candidate.x - anchorPt.x;
        const dy = candidate.y - anchorPt.y;
        const len = Math.hypot(dx, dy);
        if (len * this.scale >= 6) {
          if (Math.abs(dy) < 1e-6) {
            axisSnap = {
              axis: 'h',
              label: '水平',
              anchor: anchorPt,
              pt: candidate,
              lengthPt: Math.abs(dx),
            };
          } else if (Math.abs(dx) < 1e-6) {
            axisSnap = {
              axis: 'v',
              label: '垂直',
              anchor: anchorPt,
              pt: candidate,
              lengthPt: Math.abs(dy),
            };
          }
        }
      } else if (mode === 'square') {
        candidate = constrainSquare(anchorPt, rawPt);
      }
    } else if (!altKey && this.state.orthoSnapEnabled && anchorPt && mode === 'angle45') {
      const ortho = snapOrthoAxis(anchorPt, rawPt, { scale: this.scale });
      if (ortho) {
        candidate = ortho.pt;
        axisSnap = {
          axis: ortho.axis,
          label: ortho.label,
          anchor: anchorPt,
          pt: ortho.pt,
          lengthPt: ortho.lengthPt,
        };
      }
    }

    if (!this.state.snapEnabled || altKey || this.state.tool === 'eraser') {
      return { pt: candidate, snap: null, axisSnap };
    }

    const targets = this._getSnapTargets(excludeId);
    const radiusPt = SNAP_RADIUS_PX / this.scale;
    const snap = findSnapTarget(rawPt, targets, radiusPt);
    if (snap) {
      const snappedPt = { x: snap.x, y: snap.y };
      let alignedAxisSnap = null;
      if (anchorPt && mode === 'angle45') {
        const dx = snappedPt.x - anchorPt.x;
        const dy = snappedPt.y - anchorPt.y;
        const len = Math.hypot(dx, dy);
        if (len * this.scale >= 6) {
          if (Math.abs(dy) < 0.15) {
            alignedAxisSnap = {
              axis: 'h',
              label: '水平',
              anchor: anchorPt,
              pt: snappedPt,
              lengthPt: Math.abs(dx),
            };
          } else if (Math.abs(dx) < 0.15) {
            alignedAxisSnap = {
              axis: 'v',
              label: '垂直',
              anchor: anchorPt,
              pt: snappedPt,
              lengthPt: Math.abs(dy),
            };
          }
        }
      }
      return { pt: snappedPt, snap, axisSnap: alignedAxisSnap };
    }
    return { pt: candidate, snap: null, axisSnap };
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

    const { widthPt: wPt, heightPt: hPt } = this._getViewport();
    const rawScale = Math.min(availW / wPt, availH / hPt);
    this.scale = Math.max(0.2, Math.min(rawScale, 1.8));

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
    this.canvas.addEventListener('dblclick', (e) => {
      if (this.state?.tool === 'polyline' && this.polylineDraft && this.polylineDraft.points.length >= 2) {
        e.preventDefault();
        this.commitPolyline(false);
      }
    });
    this.canvas.addEventListener('pointerleave', () => {
      if (!this.isPointerDown) {
        this.cursorPs = null;
        this.activeSnap = null;
        this.activeAxisSnap = null;
        if (this.canvas.dataset.textHover) {
          this.canvas.dataset.textHover = '';
          this.callbacks.onTextHover?.(null);
        }
        this.callbacks.onCursorMove?.(null, null, null);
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
    if (this.state.mode === 'preview') return;
    e.preventDefault();
    this.callbacks.onCanvasInteract?.();

    const rawPt = this.getEventPsPoint(e);
    const tool = this.state.tool;
    this.shiftHeld = e.shiftKey;

    // Text tool: drag existing text to reposition, double-click to edit, or click empty plate to place new text
    if (tool === 'text') {
      const hitText = findTextItemAt(this.state.items, rawPt, 6 / this.scale);
      if (hitText) {
        try { this.canvas.setPointerCapture(e.pointerId); } catch {}
        this.isPointerDown = true;
        this.activePointerId = e.pointerId;
        this.canvas.dataset.textHover = 'grabbing';
        this.draggingText = {
          item: hitText,
          offsetX: hitText.x - rawPt.x,
          offsetY: hitText.y - rawPt.y,
          startX: hitText.x,
          startY: hitText.y,
          moved: false,
          undoPushed: false,
        };
        this.callbacks.onSelectItem?.(hitText.id);
        this.render();
        return;
      }

      const { pt, snap } = this._resolvePoint(rawPt, { altKey: e.altKey });
      this.cursorPs = pt;
      this.activeSnap = snap;
      this.activeAxisSnap = null;
      this.callbacks.onCursorMove?.(pt, snap, null);
      const canvasPt = this.psToCanvas(pt);
      this.callbacks.onTextPlace?.(pt, canvasPt, this.scale);
      this.render();
      return;
    }

    // Circular Arc tool: 3 points (Start -> End -> Curve bulge), supports both 3-click and drag-then-bend
    if (tool === 'arc') {
      const { pt, snap, axisSnap } = this._resolvePoint(rawPt, {
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        anchorPt: this.arcDraft?.step === 1 ? this.arcDraft.p1 : null,
        mode: this.arcDraft?.step === 1 ? 'angle45' : 'free',
      });
      this.cursorPs = pt;
      this.activeSnap = snap;
      this.activeAxisSnap = this.arcDraft?.step === 1 ? null : axisSnap;
      this.callbacks.onCursorMove?.(pt, snap, this.activeAxisSnap);

      if (!this.arcDraft) {
        try { this.canvas.setPointerCapture(e.pointerId); } catch {}
        this.isPointerDown = true;
        this.activePointerId = e.pointerId;
        this.arcDraft = { step: 1, p1: { x: pt.x, y: pt.y }, dragged: false };
        this.callbacks.onArcStateChange?.(this.arcDraft);
        this.render();
        return;
      }

      if (this.arcDraft.step === 1) {
        if (dist(this.arcDraft.p1, pt) < 2) return;
        this.arcDraft = { step: 2, p1: this.arcDraft.p1, p2: { x: pt.x, y: pt.y } };
        this.callbacks.onArcStateChange?.(this.arcDraft);
        this.render();
        return;
      }

      if (this.arcDraft.step === 2) {
        const arcGeom = computeArcFromThreePoints(this.arcDraft.p1, this.arcDraft.p2, pt);
        const p1 = this.arcDraft.p1;
        const p2 = this.arcDraft.p2;
        this.arcDraft = null;
        this.clearSnap();
        this.callbacks.onArcStateChange?.(null);

        if (arcGeom) {
          const id = `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          const fillOn = Boolean(this.state.fillEnabled);
          this.callbacks.onCommitItem?.({
            id,
            type: 'arc',
            cx: arcGeom.cx,
            cy: arcGeom.cy,
            r: arcGeom.r,
            startAngle: arcGeom.startAngle,
            endAngle: arcGeom.endAngle,
            ccw: arcGeom.ccw,
            color: this.state.strokeColor,
            fillColor: this.state.strokeColor,
            lineWidth: this.state.lineWidth,
            strokeEnabled: !fillOn,
            fillEnabled: fillOn,
          });
        } else if (dist(p1, p2) >= 2) {
          // Collinear fallback -> straight line between p1 and p2
          const id = `l-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          this.callbacks.onCommitItem?.({
            id,
            type: 'line',
            x1: p1.x,
            y1: p1.y,
            x2: p2.x,
            y2: p2.y,
            color: this.state.strokeColor,
            lineWidth: this.state.lineWidth,
            strokeEnabled: true,
            fillEnabled: false,
          });
        } else {
          this.callbacks.onDraftChange?.(null);
          this.render();
        }
        return;
      }
    }

    // Polyline mode works by clicking sequential vertices (with live magnetic snap)
    if (tool === 'polyline') {
      const prevPt =
        this.polylineDraft && this.polylineDraft.points.length > 0
          ? this.polylineDraft.points[this.polylineDraft.points.length - 1]
          : null;
      const { pt, snap } = this._resolvePoint(rawPt, {
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        anchorPt: prevPt,
        mode: 'angle45',
      });
      this.cursorPs = pt;
      this.activeSnap = snap;
      this.activeAxisSnap = null;
      this.callbacks.onCursorMove?.(pt, snap, null);

      const now = performance.now();
      const isDoubleTap =
        this.polylineDraft &&
        this.polylineDraft.points.length >= 2 &&
        this.lastPolylineTapPt &&
        now - this.lastPolylineTapTime < 340 &&
        dist(pt, this.lastPolylineTapPt) < 10 / this.scale;

      this.lastPolylineTapTime = now;
      this.lastPolylineTapPt = pt;

      if (isDoubleTap) {
        this.commitPolyline(false);
        return;
      }

      // Clicking start vertex closes the polygon cleanly
      if (snap && snap.kind === 'close' && this.polylineDraft && this.polylineDraft.points.length >= 3) {
        this.commitPolyline(true);
        return;
      }

      if (!this.polylineDraft) {
        const id = `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const fillOn = Boolean(this.state.fillEnabled);
        this.polylineDraft = {
          id,
          type: 'polyline',
          points: [{ x: pt.x, y: pt.y }],
          closed: false,
          color: this.state.strokeColor,
          fillColor: this.state.strokeColor,
          lineWidth: this.state.lineWidth,
          strokeEnabled: !fillOn,
          fillEnabled: fillOn,
        };
      } else {
        // Avoid accidental zero-distance duplicate vertex
        const last = this.polylineDraft.points[this.polylineDraft.points.length - 1];
        if (!last || dist(last, pt) >= 1) {
          this.polylineDraft.points.push({ x: pt.x, y: pt.y });
        }
        const fillOn = Boolean(this.state.fillEnabled);
        this.polylineDraft.color = this.state.strokeColor;
        this.polylineDraft.fillColor = this.state.strokeColor;
        this.polylineDraft.lineWidth = this.state.lineWidth;
        this.polylineDraft.strokeEnabled = !fillOn;
        this.polylineDraft.fillEnabled = fillOn;
      }

      this.callbacks.onPolylineStateChange?.(this.polylineDraft);
      this.callbacks.onDraftChange?.(this._buildPolylinePreviewDraft());
      this.render();
      return;
    }

    try { this.canvas.setPointerCapture(e.pointerId); } catch {}
    this.isPointerDown = true;
    this.activePointerId = e.pointerId;

    const { pt, snap } = this._resolvePoint(rawPt, { altKey: e.altKey });
    this.cursorPs = pt;
    this.activeSnap = snap;
    this.activeAxisSnap = null;
    this.dragStartPs = pt;
    this.dragStartSnapped = Boolean(snap);
    this.callbacks.onCursorMove?.(pt, snap, null);

    const id = `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

    if (tool === 'eraser') {
      this.eraserDirty = false;
      this._applyEraserAt(rawPt);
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
      const fillOn = Boolean(this.state.fillEnabled);
      this.draftItem = {
        id,
        type: 'rect',
        x: pt.x,
        y: pt.y,
        w: 0,
        h: 0,
        color: this.state.strokeColor,
        fillColor: this.state.strokeColor,
        lineWidth: this.state.lineWidth,
        strokeEnabled: !fillOn,
        fillEnabled: fillOn,
      };
    } else if (tool === 'ellipse') {
      const fillOn = Boolean(this.state.fillEnabled);
      this.draftItem = {
        id,
        type: 'ellipse',
        cx: pt.x,
        cy: pt.y,
        rx: 0,
        ry: 0,
        color: this.state.strokeColor,
        fillColor: this.state.strokeColor,
        lineWidth: this.state.lineWidth,
        strokeEnabled: !fillOn,
        fillEnabled: fillOn,
      };
    }

    this.callbacks.onDraftChange?.(this.draftItem);
    this.render();
  }

  _onPointerMove(e) {
    if (!this.state) return;
    const rawPt = this.getEventPsPoint(e);
    if (this.state.mode === 'preview') {
      this.cursorPs = rawPt;
      this.activeSnap = null;
      this.activeAxisSnap = null;
      this.callbacks.onCursorMove?.(rawPt, null, null);
      this.renderRulers();
      return;
    }
    this.shiftHeld = e.shiftKey;

    // Active drag to reposition an existing placed text item
    if (this.draggingText && this.isPointerDown && e.pointerId === this.activePointerId) {
      const drag = this.draggingText;
      const desiredPt = {
        x: Math.max(0, Math.min(this.state.widthPt, rawPt.x + drag.offsetX)),
        y: Math.max(0, Math.min(this.state.heightPt, rawPt.y + drag.offsetY)),
      };
      const { pt, snap } = this._resolvePoint(desiredPt, {
        altKey: e.altKey,
        excludeId: drag.item.id,
      });
      const clampedPt = {
        x: Math.max(0, Math.min(this.state.widthPt, pt.x)),
        y: Math.max(0, Math.min(this.state.heightPt, pt.y)),
      };

      if (!drag.moved && dist(clampedPt, { x: drag.startX, y: drag.startY }) >= 2 / this.scale) {
        drag.moved = true;
      }

      if (drag.moved) {
        if (!drag.undoPushed) {
          this.callbacks.onTextMoveStart?.();
          drag.undoPushed = true;
        }
        drag.item.x = clampedPt.x;
        drag.item.y = clampedPt.y;
        this.callbacks.onTextMoveLive?.();
      }

      this.cursorPs = clampedPt;
      this.activeSnap = snap;
      this.activeAxisSnap = null;
      this.callbacks.onCursorMove?.(clampedPt, snap, null);
      this.render();
      return;
    }

    if (!this.isPointerDown || e.pointerId !== this.activePointerId) {
      // Hovering existing text while using Text tool: show grab cursor & highlight
      if (this.state.tool === 'text') {
        const hitText = findTextItemAt(this.state.items, rawPt, 6 / this.scale);
        this.canvas.dataset.textHover = hitText ? 'move' : '';
        this.callbacks.onTextHover?.(hitText ? hitText.id : null);
        if (hitText) {
          this.cursorPs = rawPt;
          this.activeSnap = null;
          this.activeAxisSnap = null;
          this.callbacks.onCursorMove?.(rawPt, null, null);
          this.render();
          return;
        }
      } else if (this.canvas.dataset.textHover) {
        this.canvas.dataset.textHover = '';
      }

      const anchor =
        this.state.tool === 'polyline' && this.polylineDraft && this.polylineDraft.points.length > 0
          ? this.polylineDraft.points[this.polylineDraft.points.length - 1]
          : this.state.tool === 'arc' && this.arcDraft?.step === 1
            ? this.arcDraft.p1
            : null;
      const { pt, snap, axisSnap } = this._resolvePoint(rawPt, {
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        anchorPt: anchor,
        mode: anchor ? 'angle45' : 'free',
      });
      this.cursorPs = pt;
      this.activeSnap = snap;
      this.activeAxisSnap = axisSnap;
      this.callbacks.onCursorMove?.(pt, snap, axisSnap);

      if (this.state.tool === 'arc' && this.arcDraft?.step === 2) {
        const arcGeom = computeArcFromThreePoints(this.arcDraft.p1, this.arcDraft.p2, pt);
        if (arcGeom) {
          const fillOn = Boolean(this.state.fillEnabled);
          this.callbacks.onDraftChange?.({
            id: 'draft-arc',
            type: 'arc',
            cx: arcGeom.cx,
            cy: arcGeom.cy,
            r: arcGeom.r,
            startAngle: arcGeom.startAngle,
            endAngle: arcGeom.endAngle,
            ccw: arcGeom.ccw,
            color: this.state.strokeColor,
            fillColor: this.state.strokeColor,
            lineWidth: this.state.lineWidth,
            strokeEnabled: !fillOn,
            fillEnabled: fillOn,
          });
        } else {
          this.callbacks.onDraftChange?.(null);
        }
      }

      this.render();
      return;
    }

    // Arc step 1 drag-from-start-to-end gesture
    if (this.state.tool === 'arc' && this.arcDraft?.step === 1) {
      const { pt, snap, axisSnap } = this._resolvePoint(rawPt, {
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        anchorPt: this.arcDraft.p1,
        mode: 'angle45',
      });
      this.cursorPs = pt;
      this.activeSnap = snap;
      this.activeAxisSnap = axisSnap;
      this.callbacks.onCursorMove?.(pt, snap, axisSnap);
      if (dist(this.arcDraft.p1, pt) >= 6 / this.scale) {
        this.arcDraft.dragged = true;
      }
      this.render();
      return;
    }

    if (this.state.tool === 'eraser') {
      this.cursorPs = rawPt;
      this.activeSnap = null;
      this.activeAxisSnap = null;
      this.callbacks.onCursorMove?.(rawPt, null, null);
      this._applyEraserAt(rawPt);
      this.render();
      return;
    }

    if (!this.draftItem) return;

    if (this.draftItem.type === 'freehand') {
      const { pt, snap } = this._resolvePoint(rawPt, { altKey: e.altKey });
      this.cursorPs = pt;
      this.activeSnap = snap;

      const pts = this.draftItem.points;
      const last = pts[pts.length - 1];
      if (!last || dist(pt, last) >= 1.0) {
        pts.push(pt);
      }

      if (this.state.orthoSnapEnabled && !e.altKey) {
        const orthoFree = detectOrthoFreehandStroke(pts, {
          scale: this.scale,
          startSnapped: this.dragStartSnapped,
          endSnapped: Boolean(snap),
        });
        this.activeAxisSnap = orthoFree
          ? {
              axis: orthoFree.axis,
              label: orthoFree.label,
              anchor: { x: orthoFree.x1, y: orthoFree.y1 },
              pt: { x: orthoFree.x2, y: orthoFree.y2 },
              lengthPt: orthoFree.lengthPt,
              fromFreehand: true,
            }
          : null;
      } else {
        this.activeAxisSnap = null;
      }
      this.callbacks.onCursorMove?.(pt, snap, this.activeAxisSnap);
    } else if (this.draftItem.type === 'line') {
      const { pt, snap, axisSnap } = this._resolvePoint(rawPt, {
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        anchorPt: this.dragStartPs,
        mode: 'angle45',
      });
      this.cursorPs = pt;
      this.activeSnap = snap;
      this.activeAxisSnap = axisSnap;
      this.callbacks.onCursorMove?.(pt, snap, axisSnap);
      this.draftItem.x2 = pt.x;
      this.draftItem.y2 = pt.y;
    } else if (this.draftItem.type === 'rect') {
      const { pt, snap } = this._resolvePoint(rawPt, {
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        anchorPt: this.dragStartPs,
        mode: 'square',
      });
      this.cursorPs = pt;
      this.activeSnap = snap;
      this.activeAxisSnap = null;
      this.callbacks.onCursorMove?.(pt, snap, null);
      this.draftItem.x = this.dragStartPs.x;
      this.draftItem.y = this.dragStartPs.y;
      this.draftItem.w = pt.x - this.dragStartPs.x;
      this.draftItem.h = pt.y - this.dragStartPs.y;
    } else if (this.draftItem.type === 'ellipse') {
      const { pt, snap } = this._resolvePoint(rawPt, {
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        anchorPt: this.dragStartPs,
        mode: 'square',
      });
      this.cursorPs = pt;
      this.activeSnap = snap;
      this.activeAxisSnap = null;
      this.callbacks.onCursorMove?.(pt, snap, null);
      this.draftItem.cx = (this.dragStartPs.x + pt.x) / 2;
      this.draftItem.cy = (this.dragStartPs.y + pt.y) / 2;
      this.draftItem.rx = Math.abs(pt.x - this.dragStartPs.x) / 2;
      this.draftItem.ry = Math.abs(pt.y - this.dragStartPs.y) / 2;
    }

    this.callbacks.onDraftChange?.(this.draftItem);
    this.render();
  }

  _onPointerUp(e) {
    if (!this.isPointerDown || e.pointerId !== this.activePointerId) return;
    try {
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    } catch {}
    this.isPointerDown = false;
    this.activePointerId = null;

    if (this.draggingText) {
      const drag = this.draggingText;
      this.draggingText = null;
      this.canvas.dataset.textHover = 'move';
      this.clearSnap();
      if (drag.moved) {
        this.lastTextClickTime = 0;
        this.lastTextClickId = null;
        this.callbacks.onTextMoveEnd?.();
      } else {
        const now = performance.now();
        const isDbl =
          this.lastTextClickId === drag.item.id &&
          now - this.lastTextClickTime < 380;
        if (isDbl) {
          this.lastTextClickTime = 0;
          this.lastTextClickId = null;
          this.callbacks.onTextEdit?.(drag.item);
        } else {
          this.lastTextClickTime = now;
          this.lastTextClickId = drag.item.id;
        }
      }
      this.render();
      return;
    }

    // Arc drag-then-bend: releasing after dragging from p1 fixes p2 and enters bulge step
    if (this.state.tool === 'arc' && this.arcDraft?.step === 1) {
      this.activeAxisSnap = null;
      this.callbacks.onCursorMove?.(this.cursorPs, this.activeSnap, null);
      if (
        this.arcDraft.dragged &&
        this.cursorPs &&
        dist(this.arcDraft.p1, this.cursorPs) >= 6 / this.scale
      ) {
        this.arcDraft = {
          step: 2,
          p1: this.arcDraft.p1,
          p2: { x: this.cursorPs.x, y: this.cursorPs.y },
        };
        this.callbacks.onArcStateChange?.(this.arcDraft);
      }
      this.render();
      return;
    }

    if (this.state.tool === 'eraser') {
      if (this.eraserDirty) {
        this.callbacks.onEraseComplete?.();
      }
      this.eraserDirty = false;
      this.render();
      return;
    }

    let finished = this.draftItem;
    const endSnap = this.activeSnap;
    const startWasSnapped = this.dragStartSnapped;

    // If finishing a freehand stroke while magnetically snapped, lock exact final point
    if (finished && finished.type === 'freehand' && endSnap) {
      const last = finished.points[finished.points.length - 1];
      if (!last || dist(last, endSnap) > 0.01) {
        finished.points.push({ x: endSnap.x, y: endSnap.y });
      }
    }

    // Auto-straighten nearly-horizontal or nearly-vertical freehand straight strokes into crisp lines
    if (finished && finished.type === 'freehand' && this.state.orthoSnapEnabled && !e.altKey) {
      const orthoFree = detectOrthoFreehandStroke(finished.points, {
        scale: this.scale,
        startSnapped: startWasSnapped,
        endSnapped: Boolean(endSnap),
      });
      if (orthoFree) {
        finished = {
          id: finished.id,
          type: 'line',
          x1: orthoFree.x1,
          y1: orthoFree.y1,
          x2: orthoFree.x2,
          y2: orthoFree.y2,
          color: finished.color,
          lineWidth: finished.lineWidth,
          strokeEnabled: true,
          fillEnabled: false,
        };
      }
    }

    this.draftItem = null;
    this.dragStartPs = null;
    this.dragStartSnapped = false;
    this.activeAxisSnap = null;
    this.callbacks.onCursorMove?.(this.cursorPs, this.activeSnap, null);

    if (!finished) return;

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

    if (this.state.showGrid) {
      this._drawGrid(ctx);
    }

    if (this.state.mode === 'preview') {
      const vp = this._getViewport();
      if (this.state.previewResult) {
        renderPostScriptPreview(ctx, this.state.previewResult, {
          scale: this.scale,
          originX: vp.originX,
          originY: vp.originY,
          heightPt: vp.heightPt,
        });
      }
      if (this.state.showBBox && this.state.previewResult?.hasContent) {
        this._drawBoundingBox(ctx, this.state.previewResult.bbox);
      }
      this._drawOriginMarker(ctx);
      this.renderRulers();
      return;
    }

    if (this.state.showBBox && this.state.lastCompile?.hasContent) {
      this._drawBoundingBox(ctx, this.state.lastCompile.bbox);
    }

    const activeHighlightId = this.state.hoveredId || this.state.selectedId;

    this.state.items.forEach((item, index) => {
      if (this.state.editingItemId && item.id === this.state.editingItemId) return;
      const isHighlighted = item.id === activeHighlightId;
      this._drawItem(ctx, item, false, isHighlighted, index);
    });

    // Live node preview on all freehand strokes while actively adjusting the sampling slider
    if (this.state.showSampleNodes) {
      this._drawSamplingPreviewNodes(ctx);
    }

    if (this.draftItem) {
      this._drawItem(ctx, this.draftItem, true, false, this.state.items.length);
    }

    if (this.polylineDraft) {
      this._drawActivePolyline(ctx);
    }

    if (this.arcDraft) {
      this._drawActiveArc(ctx);
    }

    // Horizontal / vertical draftsman axis alignment guide
    if (this.activeAxisSnap && this.state.tool !== 'eraser') {
      this._drawAxisSnapGuide(ctx);
    }

    // Approachable snap anchors + magnetic lock reticle
    if (this.state.snapEnabled && this.state.tool !== 'eraser') {
      this._drawSnapGuides(ctx);
    }

    this._drawOriginMarker(ctx);

    if (this.state.tool === 'eraser' && this.cursorPs) {
      this._drawEraserCursor(ctx, this.cursorPs);
    }

    this.renderRulers();
  }

  _drawSamplingPreviewNodes(ctx) {
    ctx.save();
    for (const item of this.state.items) {
      if (item.type !== 'freehand') continue;
      const pts = processFreehandPoints(item.points, this.state.sampleStep);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#a34d20';
      ctx.lineWidth = 1.4;
      for (const p of pts) {
        const c = this.psToCanvas(p);
        ctx.beginPath();
        ctx.arc(c.x, c.y, 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _drawActivePolyline(ctx) {
    const pts = this.polylineDraft.points;
    if (pts.length === 0) return;

    ctx.save();
    ctx.lineCap = LINECAP_MAP[this.state.lineCap] || 'round';
    ctx.lineJoin = LINEJOIN_MAP[this.state.lineJoin] || 'round';

    const lwPx = Math.max(1, (this.polylineDraft.lineWidth || 2) * this.scale);

    // Draw placed segments
    if (pts.length >= 2) {
      ctx.beginPath();
      const first = this.psToCanvas(pts[0]);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < pts.length; i++) {
        const c = this.psToCanvas(pts[i]);
        ctx.lineTo(c.x, c.y);
      }
      ctx.strokeStyle = this.polylineDraft.color;
      ctx.lineWidth = lwPx;
      ctx.stroke();
    }

    // Rubber-band preview segment from last vertex to cursor
    if (this.cursorPs) {
      const last = this.psToCanvas(pts[pts.length - 1]);
      const cur = this.psToCanvas(this.cursorPs);
      ctx.save();
      ctx.strokeStyle = this.activeSnap || this.activeAxisSnap ? '#a34d20' : '#335c81';
      ctx.lineWidth = Math.max(1.25, lwPx * 0.75);
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(cur.x, cur.y);
      ctx.stroke();
      ctx.restore();
    }

    // Draw placed vertex pins (highlight start vertex so user sees where to close)
    pts.forEach((p, idx) => {
      const c = this.psToCanvas(p);
      ctx.beginPath();
      ctx.arc(c.x, c.y, idx === 0 && pts.length >= 3 ? 4.5 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = idx === 0 ? '#a34d20' : '#ffffff';
      ctx.strokeStyle = idx === 0 ? '#ffffff' : '#335c81';
      ctx.lineWidth = 1.6;
      ctx.fill();
      ctx.stroke();
    });

    ctx.restore();
  }

  _drawActiveArc(ctx) {
    const draft = this.arcDraft;
    if (!draft) return;

    ctx.save();
    ctx.lineCap = LINECAP_MAP[this.state.lineCap] || 'round';
    ctx.lineJoin = LINEJOIN_MAP[this.state.lineJoin] || 'round';
    const lwPx = Math.max(0.75, (this.state.lineWidth || 2) * this.scale);
    const p1c = this.psToCanvas(draft.p1);

    if (draft.step === 1) {
      if (this.cursorPs) {
        const cur = this.psToCanvas(this.cursorPs);
        ctx.save();
        ctx.strokeStyle = this.activeSnap || this.activeAxisSnap ? '#a34d20' : '#335c81';
        ctx.lineWidth = Math.max(1.25, lwPx * 0.75);
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(p1c.x, p1c.y);
        ctx.lineTo(cur.x, cur.y);
        ctx.stroke();
        ctx.restore();
      }
      ctx.beginPath();
      ctx.arc(p1c.x, p1c.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#a34d20';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (draft.step === 2) {
      const p2c = this.psToCanvas(draft.p2);
      const arcGeom = this.cursorPs
        ? computeArcFromThreePoints(draft.p1, draft.p2, this.cursorPs)
        : null;

      if (arcGeom) {
        const cc = this.psToCanvas({ x: arcGeom.cx, y: arcGeom.cy });
        const rPx = arcGeom.r * this.scale;

        // Subtle draftsman compass radii & center mark
        if (rPx < 4000) {
          ctx.save();
          ctx.strokeStyle = 'rgba(51, 92, 129, 0.32)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 4]);
          ctx.beginPath();
          ctx.moveTo(cc.x, cc.y);
          ctx.lineTo(p1c.x, p1c.y);
          ctx.moveTo(cc.x, cc.y);
          ctx.lineTo(p2c.x, p2c.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.strokeStyle = '#335c81';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(cc.x - 4, cc.y);
          ctx.lineTo(cc.x + 4, cc.y);
          ctx.moveTo(cc.x, cc.y - 4);
          ctx.lineTo(cc.x, cc.y + 4);
          ctx.stroke();
          ctx.restore();
        }

        // Live arc preview matching final stroke / fill
        const startRad = (-arcGeom.startAngle * Math.PI) / 180;
        const endRad = (-arcGeom.endAngle * Math.PI) / 180;
        ctx.beginPath();
        ctx.arc(cc.x, cc.y, rPx, startRad, endRad, Boolean(arcGeom.ccw));
        if (this.state.fillEnabled) {
          ctx.fillStyle = this.state.strokeColor;
          ctx.fill();
        } else {
          ctx.strokeStyle = this.state.strokeColor;
          ctx.lineWidth = lwPx;
          ctx.stroke();
        }

        // Bulge point indicator
        const curC = this.psToCanvas(this.cursorPs);
        ctx.beginPath();
        ctx.arc(curC.x, curC.y, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = '#335c81';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.fill();
        ctx.stroke();
      } else {
        // Collinear chord fallback indicator
        ctx.save();
        ctx.strokeStyle = '#335c81';
        ctx.lineWidth = Math.max(1.25, lwPx * 0.75);
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(p1c.x, p1c.y);
        ctx.lineTo(p2c.x, p2c.y);
        ctx.stroke();
        ctx.restore();
      }

      // Endpoint pins
      for (const c of [p1c, p2c]) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#a34d20';
        ctx.lineWidth = 1.6;
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  _drawAxisSnapGuide(ctx) {
    const info = this.activeAxisSnap;
    if (!info || !info.anchor || !info.pt) return;

    const a = this.psToCanvas(info.anchor);
    const b = this.psToCanvas(info.pt);

    ctx.save();

    // Subtle full-plate draftsman T-square hairline aligned to the locked axis
    ctx.strokeStyle = 'rgba(51, 92, 129, 0.34)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    if (info.axis === 'h') {
      const gy = Math.round(a.y) + 0.5;
      ctx.moveTo(0, gy);
      ctx.lineTo(this.cssWidth, gy);
    } else {
      const gx = Math.round(a.x) + 0.5;
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, this.cssHeight);
    }
    ctx.stroke();

    // When drawing freehand pen, preview the exact crisp horizontal/vertical line it will snap into on release
    if (info.fromFreehand) {
      const lwPx = Math.max(1.25, ((this.state?.lineWidth || 2.5) * this.scale) * 0.72);
      ctx.strokeStyle = 'rgba(163, 77, 32, 0.62)';
      ctx.lineWidth = lwPx;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // Crisp copper perpendicular drafting tick at anchor point
    ctx.setLineDash([]);
    ctx.strokeStyle = '#a34d20';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (info.axis === 'h') {
      ctx.moveTo(a.x, a.y - 5);
      ctx.lineTo(a.x, a.y + 5);
    } else {
      ctx.moveTo(a.x - 5, a.y);
      ctx.lineTo(a.x + 5, a.y);
    }
    ctx.stroke();

    // Compact badge next to cursor (deferred to point-snap badge when both are active to prevent overlap)
    if (!this.activeSnap) {
      const digits = this.state.integerOutput ? 0 : 1;
      const lenStr = info.lengthPt.toFixed(digits);
      const tag = info.fromFreehand
        ? `${info.label}補正 ${lenStr} pt`
        : `${info.label} ${lenStr} pt`;
      ctx.font = '600 10.5px "JetBrains Mono", Consolas, monospace';
      const tw = ctx.measureText(tag).width;
      const padX = 7;
      const boxW = tw + padX * 2 + 2;
      const boxH = 18;
      let bx = b.x + 12;
      let by = info.axis === 'h' ? b.y - 26 : b.y - 9;
      if (bx + boxW > this.cssWidth - 4) bx = b.x - boxW - 12;
      if (by < 4) by = b.y + 10;
      if (by + boxH > this.cssHeight - 4) by = this.cssHeight - boxH - 4;

      ctx.fillStyle = '#1b2a3d';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.fillStyle = '#d97f4e';
      ctx.fillRect(bx, by, 2.5, boxH);
      ctx.fillStyle = '#f6f3ec';
      ctx.fillText(tag, bx + padX + 1.5, by + 12.5);
    }

    ctx.restore();
  }

  _drawSnapGuides(ctx) {
    if (!this.cursorPs) return;
    const excludeId = this.draggingText ? this.draggingText.item.id : null;
    const targets = this._getSnapTargets(excludeId);
    if (targets.length === 0) return;

    const approachPt = APPROACH_RADIUS_PX / this.scale;
    ctx.save();

    // Gently reveal nearby connectable endpoints/corners within approach radius
    for (const t of targets) {
      if (t.priority > 1 && t.kind !== 'close') continue;
      if (dist(this.cursorPs, t) > approachPt) continue;
      const c = this.psToCanvas(t);
      ctx.beginPath();
      ctx.arc(c.x, c.y, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.strokeStyle = '#335c81';
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();
    }

    // Vivid copperplate magnetic lock reticle when actively snapped
    if (this.activeSnap) {
      const c = this.psToCanvas(this.activeSnap);
      ctx.strokeStyle = '#a34d20';
      ctx.fillStyle = 'rgba(163, 77, 32, 0.16)';
      ctx.lineWidth = 1.8;

      if (this.activeSnap.kind === 'close') {
        ctx.beginPath();
        ctx.arc(c.x, c.y, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        // Crisp rotated diamond target reticle
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-5.5, -5.5, 11, 11);
        ctx.strokeRect(-5.5, -5.5, 11, 11);
        ctx.restore();
      }

      // Center pin
      ctx.fillStyle = '#a34d20';
      ctx.beginPath();
      ctx.arc(c.x, c.y, 2.2, 0, Math.PI * 2);
      ctx.fill();

      // Compact coordinate + kind pill beside snap point
      const digits = this.state.integerOutput ? 0 : 1;
      const axisSuffix = this.activeAxisSnap ? `·${this.activeAxisSnap.label}` : '';
      const tag = `${this.activeSnap.label}${axisSuffix} (${this.activeSnap.x.toFixed(digits)}, ${this.activeSnap.y.toFixed(digits)})`;
      ctx.font = '600 10.5px "JetBrains Mono", Consolas, monospace';
      const tw = ctx.measureText(tag).width;
      const padX = 6;
      const boxW = tw + padX * 2;
      const boxH = 18;
      let bx = c.x + 11;
      let by = c.y - 24;
      if (bx + boxW > this.cssWidth - 4) bx = c.x - boxW - 11;
      if (by < 4) by = c.y + 10;

      ctx.fillStyle = '#1b2a3d';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.fillStyle = '#f6f3ec';
      ctx.fillText(tag, bx + padX, by + 12.5);
    }

    ctx.restore();
  }

  _drawGrid(ctx) {
    const { originX, originY, widthPt: wPt, heightPt: hPt } = this._getViewport();
    const minorStep = 20;
    const majorStep = 100;

    ctx.save();
    ctx.lineWidth = 1;

    const startX = Math.ceil(originX / minorStep) * minorStep;
    const endX = originX + wPt;
    for (let x = startX; x < endX; x += minorStep) {
      if (x <= originX) continue;
      const cx = Math.round((x - originX) * this.scale) + 0.5;
      ctx.strokeStyle = x % majorStep === 0 ? '#e3ddd0' : '#f1ede4';
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, this.cssHeight);
      ctx.stroke();
    }

    const startY = Math.ceil(originY / minorStep) * minorStep;
    const endY = originY + hPt;
    for (let y = startY; y < endY; y += minorStep) {
      if (y <= originY) continue;
      const cy = Math.round((endY - y) * this.scale) + 0.5;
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
    ctx.fillStyle = 'rgba(243, 239, 230, 0.94)';
    ctx.fillRect(lx, ly, tw + 8, 14);
    ctx.fillStyle = '#21486b';
    ctx.fillText(label, lx + 4, ly + 10.5);
    ctx.restore();
  }

  _drawOriginMarker(ctx) {
    const { originX, originY, widthPt, heightPt } = this._getViewport();
    if (0 < originX || 0 > originX + widthPt || 0 < originY || 0 > originY + heightPt) {
      return;
    }
    const c = this.psToCanvas({ x: 0, y: 0 });
    ctx.save();
    const ox = Math.round(c.x) + 0.5;
    const oy = Math.round(c.y) - 0.5;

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
    const sampleStep = this.state.sampleStep;

    if (item.type === 'freehand') {
      const pts = isDraft ? item.points : processFreehandPoints(item.points, sampleStep);
      if (pts.length === 0) return { isDot: false, vertices: [] };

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

    if (item.type === 'polyline') {
      const pts = item.points || [];
      if (pts.length < 2) return { isDot: false, vertices: pts };
      ctx.beginPath();
      const first = this.psToCanvas(pts[0]);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < pts.length; i++) {
        const p = this.psToCanvas(pts[i]);
        ctx.lineTo(p.x, p.y);
      }
      if (item.closed) ctx.closePath();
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

    if (item.type === 'arc') {
      const c = this.psToCanvas({ x: item.cx, y: item.cy });
      const rPx = Math.max(0.5, item.r * this.scale);
      const startRad = (-item.startAngle * Math.PI) / 180;
      const endRad = (-item.endAngle * Math.PI) / 180;
      ctx.beginPath();
      ctx.arc(c.x, c.y, rPx, startRad, endRad, Boolean(item.ccw));
      const sRad = (item.startAngle * Math.PI) / 180;
      const eRad = (item.endAngle * Math.PI) / 180;
      return {
        isDot: false,
        vertices: [
          { x: item.cx + Math.cos(sRad) * item.r, y: item.cy + Math.sin(sRad) * item.r },
          { x: item.cx + Math.cos(eRad) * item.r, y: item.cy + Math.sin(eRad) * item.r },
          { x: item.cx, y: item.cy },
        ],
      };
    }

    return { isDot: false, vertices: [] };
  }

  _drawItem(ctx, item, isDraft, isHighlighted, index) {
    ctx.save();

    if (item.type === 'text') {
      this._drawTextItem(ctx, item, isDraft, isHighlighted, index);
      ctx.restore();
      return;
    }

    ctx.lineCap = LINECAP_MAP[this.state.lineCap] || 'round';
    ctx.lineJoin = LINEJOIN_MAP[this.state.lineJoin] || 'round';

    const { isDot, vertices } = this._traceItemPath(ctx, item, isDraft);

    const strokeEnabled = item.strokeEnabled !== false;
    const fillEnabled =
      Boolean(item.fillEnabled) &&
      (item.type === 'rect' ||
        item.type === 'ellipse' ||
        item.type === 'arc' ||
        (item.type === 'polyline' && item.closed));
    const lwPx = Math.max(0.75, (item.lineWidth || 2) * this.scale);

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

    if (isHighlighted && !isDraft) {
      const b = getItemBounds(item, this.state.sampleStep, this.state.curveMode);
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

        if (vertices.length <= 64) {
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

  _drawTextItem(ctx, item, isDraft, isHighlighted, index) {
    const rawText = String(item.text || '');
    if (!rawText) return;
    const fsPt = Math.max(4, item.fontSize || 24);
    const fsPx = fsPt * this.scale;
    const lineStepPt = fsPt * 1.25;
    const lines = rawText.split('\n');

    ctx.font = buildCanvasFont(item.fontFamily, fsPx);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = item.align || 'left';
    ctx.fillStyle = item.color || '#1b2a3d';

    lines.forEach((lineText, li) => {
      if (!lineText) return;
      const c = this.psToCanvas({ x: item.x, y: item.y - li * lineStepPt });
      ctx.fillText(lineText, c.x, c.y);
    });

    if (isHighlighted && !isDraft) {
      const b = getItemBounds(item);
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
          Math.max(12, Math.round(br.x - tl.x) + 7),
          Math.max(12, Math.round(br.y - tl.y) + 7)
        );
        ctx.setLineDash([]);

        // Baseline anchor pin
        const originC = this.psToCanvas({ x: item.x, y: item.y });
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#a34d20';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(originC.x, originC.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const tag = `#${String(index + 1).padStart(2, '0')}`;
        ctx.font = '700 10px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        const bx = Math.max(2, Math.min(this.cssWidth - 34, tl.x - 4));
        const by = tl.y > 22 ? tl.y - 20 : br.y + 6;
        ctx.fillStyle = '#a34d20';
        ctx.fillRect(bx, by, 28, 15);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(tag, bx + 4, by + 11);
        ctx.restore();
      }
    }
  }

  renderRulers() {
    if (!this.state || !this.rulerTop || !this.rulerLeft) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const { originX, originY, widthPt: wPt, heightPt: hPt } = this._getViewport();
    const rulerPad = 26;
    const major = 100;
    const minor = 20;

    // Top horizontal ruler (originX -> originX + wPt)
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
    const startX = Math.ceil(originX / minor) * minor;
    const endX = originX + wPt;
    for (let x = startX; x <= endX; x += minor) {
      const px = Math.round((x - originX) * this.scale) + 0.5;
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
      const cx = Math.round((this.cursorPs.x - originX) * this.scale) + 0.5;
      tctx.strokeStyle = '#a34d20';
      tctx.lineWidth = 1.5;
      tctx.beginPath();
      tctx.moveTo(cx, 0);
      tctx.lineTo(cx, rulerPad);
      tctx.stroke();
    }

    // Left vertical ruler (originY at bottom -> originY + hPt at top — true PostScript Y axis!)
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
    const startY = Math.ceil(originY / minor) * minor;
    const endY = originY + hPt;
    for (let y = startY; y <= endY; y += minor) {
      const py = Math.round((endY - y) * this.scale) + 0.5;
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
      const cy = Math.round((endY - this.cursorPs.y) * this.scale) + 0.5;
      lctx.strokeStyle = '#a34d20';
      lctx.lineWidth = 1.5;
      lctx.beginPath();
      lctx.moveTo(0, cy);
      lctx.lineTo(rulerPad, cy);
      lctx.stroke();
    }
  }
}
